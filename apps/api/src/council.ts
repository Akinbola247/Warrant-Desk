/**
 * Forms the custodian council from the operator's side, for custodians who
 * have handed over their node addresses: creates each custodian organization
 * (owned by `--owner`, an existing user), deploys its account, registers its
 * node and seats it on-chain. Each custodian then accepts its seat with its
 * own passkey in the web app, and the three nodes generate the auditor key.
 *
 *   pnpm --filter api council --owner you@example.org --country GB \
 *     --custodian "1;Custodian One Ltd;independent;G…;https://node-1.example.org" \
 *     --custodian "2;…" --custodian "3;…"
 *
 * Idempotent: rerunning skips whatever is already in place. Needs
 * ADMIN_SECRET and RELAYER_SECRETS.
 */
import { parseArgs } from 'node:util';
import { StrKey } from '@stellar/stellar-sdk';
import { read } from '@warrant-desk/chain';
import { Accounts } from './accounts.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { Kyc } from './kyc.js';
import { OperatorChain } from './operatorChain.js';
import { Relayer, warrantDeskPolicy } from './relayer.js';

const { values } = parseArgs({
  options: { owner: { type: 'string' }, country: { type: 'string' }, custodian: { type: 'string', multiple: true } },
});
const usage = 'usage: council --owner <email> --country <ISO alpha-2> --custodian "<seat>;<legal name>;<independent|operator>;<node G…>;<node URL>" (x3)';
const specs = (values.custodian ?? []).map((s) => {
  const [seat, name, independence, node, url] = s.split(';').map((x) => x.trim());
  if (!/^[123]$/.test(seat) || !name || !['independent', 'operator'].includes(independence) || !StrKey.isValidEd25519PublicKey(node ?? '') || !/^https?:\/\//.test(url ?? '')) {
    console.error(`bad --custodian "${s}"\n${usage}`);
    process.exit(1);
  }
  return { seat: Number(seat), name, independent: independence === 'independent', node, url: url.replace(/\/$/, '') };
});
if (!values.owner || !/^[A-Z]{2}$/.test(values.country ?? '') || !specs.length) {
  console.error(usage);
  process.exit(1);
}

const cfg = loadConfig();
const db = connect(cfg.databaseUrl);
await migrate(db);
const log = { info: (o: unknown, m?: string) => console.log(m ?? o), error: (o: unknown, m?: string) => console.error(m ?? o), warn: (o: unknown, m?: string) => console.warn(m ?? o) };
const kyc = new Kyc(db, cfg);
const relayer = new Relayer(db, cfg.chain, cfg.keys.relayers, warrantDeskPolicy(db, cfg.chain));
const accounts = new Accounts(db, cfg, relayer, kyc, log as never);
const operator = new OperatorChain(db, cfg);
if (!relayer.configured) throw new Error('RELAYER_SECRETS is required to deploy the custodian accounts');

const owner = (await db.query('select id from users where lower(email) = lower($1)', [values.owner])).rows[0];
if (!owner) throw new Error(`${values.owner} has no account yet: sign up in the web app first`);
const phase = await read<number>(cfg.chain, cfg.chain.contracts.registry, 'phase');

for (const c of specs) {
  console.log(`\nSeat ${c.seat}: ${c.name}`);
  let org = (await db.query(`select id from organizations where kind = 'custodian' and legal_name = $1`, [c.name])).rows[0];
  org ??= (
    await db.query(`insert into organizations (kind, legal_name, country, status) values ('custodian', $1, $2, 'active') returning id`, [c.name, values.country])
  ).rows[0];
  await db.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'owner') on conflict do nothing`, [owner.id, org.id]);
  await db.query('update organizations set node_address = $2, node_url = $3 where id = $1', [org.id, c.node, c.url]);
  console.log(`  organization ${org.id}, node ${c.node} at ${c.url}`);

  const address = await accounts.provisionOrg(org.id, owner.id);
  await accounts.deploy(address);
  console.log(`  account ${address} (controlled by ${values.owner}'s passkey)`);

  const seated = await read<{ account: string; node: string } | undefined>(cfg.chain, cfg.chain.contracts.registry, 'custodian', { seat: c.seat });
  if (seated?.account === address && seated.node === c.node) {
    console.log('  already seated');
  } else if (phase !== 0) {
    console.log('  the council is no longer forming: replace this seat with a proposal instead');
  } else {
    const r = await operator.seat(c.seat, org.id, c.independent);
    console.log(`  seated (${c.independent ? 'independent' : 'operator-run'}), tx ${r.tx}`);
  }
}

console.log(`\nNext: sign in as ${values.owner}, open each custodian organization's Council page and accept the seat.`);
console.log('Once all three seats are accepted and the nodes are running, they generate the auditor key and the network activates.');
await db.end();
