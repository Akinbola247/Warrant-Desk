/**
 * Creates the operator organization and invites its first administrator.
 * Prints the invitation link (email may not be configured yet).
 *
 *   pnpm --filter api exec tsx src/bootstrap.ts --email you@example.org --name "Operator Ltd" --country GB
 */
import { parseArgs } from 'node:util';
import { newToken, sha256 } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';

const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' }, country: { type: 'string' } } });
if (!values.email || !values.name || !/^[A-Z]{2}$/.test(values.country ?? '')) {
  console.error('usage: bootstrap --email <admin email> --name <operator legal name> --country <ISO alpha-2>');
  process.exit(1);
}
const cfg = loadConfig();
const db = connect(cfg.databaseUrl);
await migrate(db);
let org = (await db.query(`select id from organizations where kind = 'operator'`)).rows[0];
org ??= (
  await db.query(`insert into organizations (kind, legal_name, country, status) values ('operator', $1, $2, 'active') returning id`, [
    values.name,
    values.country,
  ])
).rows[0];
const token = newToken();
await db.query(
  `insert into invitations (email, org_id, role, token_hash, expires_at) values ($1, $2, 'owner', $3, now() + interval '2 days')`,
  [values.email, org.id, sha256(token)],
);
console.log(`Operator administrator invitation for ${values.email} (valid 2 days):\n${cfg.origin}/join/${token}`);
await db.end();
