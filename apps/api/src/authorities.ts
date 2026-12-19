/**
 * Creates authority organizations and gives one person ownership of them.
 * If the owner already has an account they become owner at once; otherwise
 * they are emailed an invitation (the link is printed too). Running it again
 * with the same names changes nothing.
 *
 *   pnpm --filter api exec tsx src/authorities.ts --owner you@example.org \
 *     --authority "Northgate Markets Supervision Board;GB;financial_regulator" \
 *     --authority "Rheinmark Regional Court;DE;court"
 *
 * Kinds: tax_authority, financial_regulator, court, law_enforcement.
 * Accreditation is still the custodians' decision: the owner adds the
 * authority's papers, the operator proposes it, and two custodians approve.
 */
import { parseArgs } from 'node:util';
import { newToken, sha256 } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { smtpMailer } from './mailer.js';

const KINDS = ['tax_authority', 'financial_regulator', 'court', 'law_enforcement'];
const { values } = parseArgs({ options: { owner: { type: 'string' }, authority: { type: 'string', multiple: true } } });
const specs = (values.authority ?? []).map((a) => {
  const [name, country, kind] = a.split(';').map((p) => p.trim());
  if (!name || name.length > 200 || !/^[A-Z]{2}$/.test(country ?? '') || !KINDS.includes(kind ?? '')) {
    console.error(`"${a}" should read "<legal name>;<ISO country>;<${KINDS.join('|')}>"`);
    process.exit(1);
  }
  return { name, country: country!, kind: kind! };
});
if (!values.owner || !/^[^@\s]+@[^@\s]+$/.test(values.owner) || specs.length === 0) {
  console.error('usage: authorities --owner <email> --authority "<legal name>;<country>;<kind>" [--authority ...]');
  process.exit(1);
}

const cfg = loadConfig();
const db = connect(cfg.databaseUrl);
await migrate(db);
const mailer = smtpMailer(cfg.smtp);
const audit = (action: string, target: string, detail: object) =>
  db.query('insert into audit_log (actor_user_id, action, target, detail) values (null,$1,$2,$3)', [action, target, JSON.stringify(detail)]);
const owner = (await db.query('select id from users where lower(email) = lower($1)', [values.owner])).rows[0] as { id: string } | undefined;

for (const a of specs) {
  console.log(`\n${a.name} (${a.country}, ${a.kind.replace('_', ' ')})`);
  let org = (await db.query(`select id from organizations where kind = 'authority' and legal_name = $1 and status <> 'applied'`, [a.name])).rows[0];
  if (org) {
    console.log(`  already exists: ${org.id}`);
  } else {
    org = (
      await db.query(`insert into organizations (kind, legal_name, country, authority_kind) values ('authority', $1, $2, $3) returning id`, [
        a.name,
        a.country,
        a.kind,
      ])
    ).rows[0];
    await audit('organization.created', org.id, { kind: 'authority', legalName: a.name, country: a.country, authorityKind: a.kind });
    console.log(`  created: ${org.id}`);
  }

  if (owner) {
    const r = await db.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'owner') on conflict do nothing`, [owner.id, org.id]);
    console.log(r.rowCount ? `  ${values.owner} is now its owner` : `  ${values.owner} is already a member`);
    continue;
  }
  const open = await db.query(
    `select 1 from invitations where org_id = $1 and lower(email) = lower($2) and accepted_at is null and expires_at > now()`,
    [org.id, values.owner],
  );
  if (open.rowCount) {
    console.log(`  ${values.owner} already has an open invitation`);
    continue;
  }
  const token = newToken();
  const inv = (
    await db.query(
      `insert into invitations (email, org_id, role, token_hash, expires_at) values ($1, $2, 'owner', $3, now() + interval '14 days') returning id`,
      [values.owner, org.id, sha256(token)],
    )
  ).rows[0];
  const link = `${cfg.origin}/join/${token}`;
  let emailed = false;
  if (mailer.configured) {
    try {
      await mailer.send({
        to: values.owner,
        subject: `You are invited to Warrant Desk for ${a.name}`,
        text: `You have been invited to join ${a.name} on Warrant Desk.\n\nAccept within 14 days: ${link}\n\nYou will create a passkey; no password is involved.`,
      });
      emailed = true;
    } catch (e) {
      console.log(`  email failed: ${(e as Error).message}`);
    }
  }
  await audit('invitation.created', inv.id, { email: values.owner, orgId: org.id, role: 'owner', emailed });
  console.log(`  invitation ${emailed ? 'emailed' : 'not emailed'} (valid 14 days): ${link}`);
}
await db.end();
