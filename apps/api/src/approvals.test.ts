/**
 * While a payment from an account waits for approval, nothing else may
 * change the balance it was proved against: other spending from that
 * account is held, and only one such request waits at a time.
 */
import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Approvals, WAITING_PAYMENT, spendsFrom } from './approvals.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Relayer } from './relayer.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.warrantdesk.test' });
const t = cfg.chain.contracts;
const ACCOUNT = 'CCSNEYP5GBJ4QDEFTN65CPW52BJPTNQZGJM7ZCMBCFOYWTTLAF4PYOGM';
const OTHER = 'CDZFTYVBGTSM46ZDJXZ7OVXRJFFCV225I35EBQLBBNA7ASY7XYDCQ52Q';
const a = (x: string) => Buffer.from(new Address(x).toScVal().toXDR()).toString('base64');
const n = (v: bigint) => Buffer.from(nativeToScVal(v, { type: 'i128' }).toXDR()).toString('base64');

const db = connect(url);
const log = { warn: () => undefined, error: () => undefined } as never;
const approvals = new Approvals(db, cfg, {} as Relayer, log, undefined, async () => null);

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
});
afterAll(() => db.end());

describe('payments waiting for approval', () => {
  it('knows which calls spend from an account', () => {
    expect(spendsFrom(cfg, { contract: t.token, fn: 'confidential_transfer', args: [a(ACCOUNT), a(OTHER), 'AAAA'] })).toBe(ACCOUNT);
    expect(spendsFrom(cfg, { contract: t.token, fn: 'merge', args: [a(ACCOUNT)] })).toBe(ACCOUNT);
    expect(spendsFrom(cfg, { contract: t.token, fn: 'withdraw', args: [a(ACCOUNT), a(ACCOUNT), n(5n), 'AAAA'] })).toBe(ACCOUNT);
    expect(spendsFrom(cfg, { contract: t.usdc, fn: 'transfer', args: [a(ACCOUNT), a(OTHER), n(5n)] })).toBe(ACCOUNT);
    expect(spendsFrom(cfg, { contract: t.token, fn: 'register', args: [a(ACCOUNT)] })).toBeNull();
    expect(spendsFrom(cfg, { contract: ACCOUNT, fn: 'add_signer', args: [a(OTHER)] })).toBeNull();
  });

  it('holds other spending from the account while one waits, and only one may wait', async () => {
    const org = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('business', 'Held Ltd', 'GB', 'active') returning id`)).rows[0].id;
    await db.query(`insert into accounts (address, org_id, label, status) values ($1, $2, 'Held Ltd', 'deployed')`, [ACCOUNT, org]);
    const merge = { contract: t.token, fn: 'merge', args: [a(ACCOUNT)] };
    const insert = () =>
      db.query(`insert into approvals (account, org_id, kind, title, money, items, valid_until) values ($1, $2, 'pay', 'A private payment', true, '[]', 1)`, [ACCOUNT, org]);
    expect(await approvals.held(merge)).toBeNull();
    await insert();
    expect(await approvals.held(merge)).toBe(WAITING_PAYMENT);
    // Another account's spending, and changes to the account itself, go on.
    expect(await approvals.held({ contract: t.token, fn: 'merge', args: [a(OTHER)] })).toBeNull();
    expect(await approvals.held({ contract: ACCOUNT, fn: 'remove_signer', args: [] })).toBeNull();
    await expect(insert()).rejects.toMatchObject({ code: '23505' });
    await db.query(`update approvals set status = 'cancelled'`);
    expect(await approvals.held(merge)).toBeNull();
  });
});
