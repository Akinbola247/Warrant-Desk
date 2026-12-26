import { deployment, rpcServer } from '@warrant-desk/chain';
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
  it('stores every deployment event once, with its accounts, and resumes from the cursor', async (ctx) => {
    const chain = deployment('testnet');
    // RPC keeps about seven days of events; once the deployment is older,
    // its setup events are gone and the archive refuses to start with a hole.
    if (chain.startLedger < (await rpcServer(chain).getHealth()).oldestLedger) ctx.skip();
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

  it('reads a new deployment from its first ledger, not from an earlier one\'s position', async (ctx) => {
    const chain = deployment('testnet');
    if (chain.startLedger < (await rpcServer(chain).getHealth()).oldestLedger) ctx.skip();
    const announced: string[] = [];
    const archive = new Archive(db, chain, async (events) => void announced.push(...events.map((e) => e.name)));
    await archive.sync();
    // The baseline rules: written when the registry is deployed, so always among its first events.
    const first = (await db.query(`select id from events where name = 'profile_set' order by id limit 1`)).rows[0].id;
    const held = () => db.query('select 1 from events where id = $1', [first]).then((r) => r.rowCount);
    // The position an earlier deployment left, already past this one's first events.
    await db.query('delete from events where id = $1', [first]);
    await db.query(`update sync_state set contracts = 'the,contracts,before'`);
    expect(await archive.sync()).toBe(1);
    expect(await held()).toBe(1);
    // Only the event that had been missed is announced.
    expect(announced).toEqual(['profile_set']);
    // A position saved before positions named their contracts is checked the same way.
    await db.query('delete from events where id = $1', [first]);
    await db.query(`update sync_state set contracts = null`);
    expect(await archive.sync()).toBe(1);
    expect(await archive.sync()).toBe(0);
  }, 300_000);
});
