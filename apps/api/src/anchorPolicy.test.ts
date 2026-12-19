/**
 * The relayer pays for a USDC transfer only when a bank anchor, asked with
 * the account's own token, confirms it is waiting for exactly that payment.
 */
import { Account, Address, MuxedAccount, nativeToScVal } from '@stellar/stellar-sdk';
import { deployment } from '@warrant-desk/chain';
import { describe, expect, it } from 'vitest';
import { type Call, anchorWithdrawalCheck } from './relayer.js';

const net = deployment('testnet');
const ACCOUNT = 'CCSNEYP5GBJ4QDEFTN65CPW52BJPTNQZGJM7ZCMBCFOYWTTLAF4PYOGM';
const ANCHOR_G = 'GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF';
const MEMO = '2664738246297780745';
const DEST = new MuxedAccount(new Account(ANCHOR_G, '0'), MEMO).accountId();
const TOML = [
  'NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"',
  'SIGNING_KEY = "GCHLHDBOKG2JWMJQBTLSL5XG6NO7ESXI2TAQKZXCXWXB5WI2X6W233PR"',
  'WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "https://testanchor.stellar.org/sep45/auth"',
  'WEB_AUTH_CONTRACT_ID = "CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX"',
  'TRANSFER_SERVER_SEP0024 = "https://testanchor.stellar.org/sep24"',
].join('\n');

const token = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub, exp: 2_000_000_000 })).toString('base64url')}.s`;
const waiting = { id: 't1', kind: 'withdrawal', status: 'pending_user_transfer_start', amount_in: '2.0000000', withdraw_anchor_account: ANCHOR_G, withdraw_memo: MEMO, withdraw_memo_type: 'id' };

function anchor(tx: object, seen: string[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    seen.push(`${u} ${(init?.headers as Record<string, string> | undefined)?.authorization ?? ''}`);
    if (u.endsWith('/.well-known/stellar.toml')) return new Response(TOML);
    if (u.startsWith('https://testanchor.stellar.org/sep24/transaction?')) return Response.json({ transaction: tx });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

const transfer = (to = DEST, amount = 20_000_000n, from = ACCOUNT, anchorTx: Call['anchor'] = { id: 't1', token: token(ACCOUNT) }): Call => ({
  contract: net.contracts.usdc,
  fn: 'transfer',
  args: [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: 'i128' })].map((v) => Buffer.from(v.toXDR()).toString('base64')),
  anchor: anchorTx,
});

describe('relaying a payment to a bank anchor', () => {
  it('relays the exact payment the anchor is waiting for, asking the anchor with the account’s token', async () => {
    const seen: string[] = [];
    expect(await anchorWithdrawalCheck(net, anchor(waiting, seen))(transfer())).toEqual({ from: ACCOUNT });
    expect(seen.some((s) => s.includes('/sep24/transaction?id=t1') && s.includes(`Bearer ${token(ACCOUNT)}`))).toBe(true);
  });

  it('refuses another amount or another address', async () => {
    const check = anchorWithdrawalCheck(net, anchor(waiting));
    expect(await check(transfer(DEST, 30_000_000n))).toBeNull();
    expect(await check(transfer(ANCHOR_G))).toBeNull();
    expect(await check(transfer(new MuxedAccount(new Account(ANCHOR_G, '0'), '1').accountId()))).toBeNull();
  });

  it('refuses a token for another account', async () => {
    const other = 'CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX';
    expect(await anchorWithdrawalCheck(net, anchor(waiting))(transfer(DEST, 20_000_000n, ACCOUNT, { id: 't1', token: token(other) }))).toBeNull();
  });

  it('refuses when the anchor is not waiting for a payment', async () => {
    expect(await anchorWithdrawalCheck(net, anchor({ ...waiting, status: 'pending_anchor' }))(transfer())).toBeNull();
    expect(await anchorWithdrawalCheck(net, anchor({ ...waiting, kind: 'deposit' }))(transfer())).toBeNull();
  });

  it('ignores anything that is not a USDC transfer with an anchor reference', async () => {
    const check = anchorWithdrawalCheck(net, anchor(waiting));
    expect(await check({ ...transfer(), anchor: undefined })).toBeNull();
    expect(await check({ ...transfer(), contract: net.contracts.token })).toBeNull();
  });
});
