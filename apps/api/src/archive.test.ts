import { deployment } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Archive } from './archive.js';
import { connect, migrate } from './db.js';

const db = connect(process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test');

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
});
afterAll(() => db.end());

describe('archive against testnet', () => {
  it('stores every deployment event once, with its accounts, and resumes from the cursor', async () => {
    const chain = deployment('testnet');
    const archive = new Archive(db, chain);
    const first = await archive.sync();
    expect(first).toBeGreaterThan(0);
    const names = (await db.query('select distinct name from events')).rows.map((r) => r.name);
    expect(names).toContain('profile_set');
    expect(names).toContain('role_granted');
    // The operator's role grant is indexed under the operator's account.
    const op = await db.query(
      `select e.name from event_accounts a join events e on e.id = a.event_id where a.account = $1`,
      [chain.roles.operator],
    );
    expect(op.rows.map((r) => r.name)).toContain('role_granted');
    // A second pass starts from the cursor and stores nothing twice.
    expect(await archive.sync()).toBe(0);
  }, 300_000);
});
