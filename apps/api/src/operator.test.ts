import { execFileSync } from 'node:child_process';
import { Keypair } from '@stellar/stellar-sdk';
import { ChainError, read } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { OperatorChain } from './operatorChain.js';
import { RegistryView } from './registryView.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const secret = (name: string) => {
  try {
    return execFileSync('/usr/local/bin/stellar', ['keys', 'secret', name]).toString().trim();
  } catch {
    return undefined;
  }
};
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.warrantdesk.test', OPERATOR_SECRET: secret('wd-operator') });
const REG = cfg.chain.contracts.registry;

let n = 0;
async function event(name: string, topics: unknown[], data: object, at = '2026-12-01T10:00:00Z') {
  n++;
  await db.query(
    `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data)
     values ($1,$2,$3,$4,$5,$6,'{}','',$7)`,
    [`${String(n).padStart(19, '0')}-0000000001`, REG, 1000 + n, at, `tx${n}`, name, JSON.stringify({ topics, data })],
  );
}

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
});
afterAll(() => db.end());

describe('registry read models', () => {
  const ada = Keypair.random().publicKey();
  const firs = Keypair.random().publicKey();

  it('folds a warrant’s history from its events', async () => {
    await event('requester_accredited', [firs], { name: 'Federal Inland Revenue Service', kind: 0, country: 'NG' });
    await event('warrant_filed', ['1', ['Named', ada]], {
      requester: firs, kind: 0, from: '1700000000', to: '1702000000', embargo_until: '0',
      doc_hash: 'ab'.repeat(32), reference: 'FIRS/2026/114', delivery_key: 'cd'.repeat(32),
    });
    await event('warrant_voted', ['1'], { seat: 1, approve: true, note: 'Order checked' });
    await event('warrant_voted', ['1'], { seat: 3, approve: true, note: '' });
    await event('warrant_approved', ['1'], { expires_at: String(Math.floor(Date.now() / 1000) + 86400) });
    await event('disclosure_attested', ['1'], { seat: 1, scope_hash: 'ee'.repeat(32), partials_hash: '11'.repeat(32), event_count: 4 });
    await event('disclosure_attested', ['1'], { seat: 3, scope_hash: 'ee'.repeat(32), partials_hash: '22'.repeat(32), event_count: 4 });
    await event('warrant_disclosed', ['1'], { scope_hash: 'ee'.repeat(32), event_count: 4 });
    await event('warrant_filed', ['2', ['Sealed', 'ff'.repeat(32)]], {
      requester: firs, kind: 0, from: '1700000000', to: '1702000000', embargo_until: '1800000000',
      doc_hash: 'ab'.repeat(32), reference: 'FIRS/2026/115', delivery_key: 'cd'.repeat(32),
    });
    await event('node_refusal', ['7', firs], { seat: 2, warrant: '2', code: 21, note: 'the warrant is pending' });

    const view = new RegistryView(db, REG, cfg.chain.contracts.policy);
    const [w2, w1] = await view.warrants();
    expect(w1).toMatchObject({
      id: 1, requesterName: 'Federal Inland Revenue Service', kind: 'tax_authority', subject: { named: ada },
      status: 'disclosed', eventCount: 4, reference: 'FIRS/2026/114',
    });
    expect(w1.votes.map((v) => v.seat)).toEqual([1, 3]);
    expect(w1.attestations).toHaveLength(2);
    expect(w2).toMatchObject({ id: 2, status: 'pending', subject: { sealed: 'ff'.repeat(32) } });
    expect(w2.refusals[0]).toMatchObject({ seat: 2, code: 21, reason: 'The warrant was not approved' });

    const [entry] = await view.log(undefined, 1);
    expect(entry.fields).toMatchObject({ refusal_id: '7', requester: firs, seat: 2, code: 21 });
    expect((await view.requesters())[0]).toMatchObject({ account: firs, kind: 'tax_authority', status: 'active' });
  });
});

describe.skipIf(!cfg.keys.operator)('operator proposals on testnet', () => {
  const chain = new OperatorChain(db, cfg);
  // Simulated only: nothing is opened on the shared testnet registry. While
  // the council forms the registry answers WrongPhase (301) after decoding the
  // arguments; once active it returns the id the proposal would get. Either
  // way the encoding matches the contract's spec.
  let active = false;
  const expectAccepted = async (p: Promise<{ id: number }>) => {
    const r = await p.catch((e: unknown) => e);
    if (active) {
      expect(r).not.toBeInstanceOf(Error);
      expect((r as { id: number }).id).toBeGreaterThan(0);
    } else {
      expect(r).toBeInstanceOf(ChainError);
      expect((r as ChainError).code).toBe(301);
    }
  };

  it('encodes every kind of proposal the registry accepts', async () => {
    active = (await read<number>(cfg.chain, REG, 'phase')) === 1;
    const org = (
      await db.query(
        `insert into organizations (kind, legal_name, country, authority_kind) values ('authority', 'Testland Revenue Office', 'KE', 'tax_authority') returning id`,
      )
    ).rows[0].id;
    await db.query(`insert into accounts (address, org_id, status) values ($1, $2, 'deployed')`, [
      'CAQ73T22RZSJPJZKKJXRKFCDD436HADS7UXBB5U7GZEWE6NU4M6HUYG3', org,
    ]);
    // Custodians vote on an authority's papers, so there have to be some.
    await expect(chain.previewProposal({ type: 'accredit', orgId: org })).rejects.toMatchObject({ status: 409 });
    await db.query(`insert into documents (kind, org_id, fingerprint, size, info, content) values ('authority', $1, $2, 1, '\\x00', '\\x00')`, [org, 'ab'.repeat(32)]);
    await expectAccepted(chain.previewProposal({ type: 'accredit', orgId: org }));
    await expectAccepted(
      chain.previewProposal({ type: 'setProfile', name: 'eu_strict', rules: { court: { max_window_days: 365, max_embargo_days: 90, expiry_days: 30 } } }),
    );
    await expectAccepted(chain.previewProposal({ type: 'assignCountry', country: 'DE', profile: 'baseline' }));
    await expectAccepted(chain.previewProposal({ type: 'refreshShares' }));
  }, 120_000);
});
