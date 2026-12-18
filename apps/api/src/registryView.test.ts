import { describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { RegistryView } from './registryView.js';

const REG = 'CREGISTRY';
const POLICY = 'CPOLICY';

/** Just enough of the events table for the read models: rows by contract and name. */
function fakeDb(rows: { name: string; topics: unknown[]; data: unknown; at?: string }[]): Db {
  const stored = rows.map((r, i) => ({
    id: String(i + 1).padStart(6, '0'), contract_id: REG, ledger: i + 1, closed_at: r.at ?? '2026-12-18T10:00:00Z', tx_hash: `tx${i}`,
    name: r.name, data: { topics: r.topics, data: r.data },
  }));
  return {
    query: async (_sql: string, [contract, names]: [string, string[]]) => ({
      rows: stored.filter((r) => r.contract_id === contract && names.includes(r.name)),
    }),
  } as unknown as Db;
}

describe('a registry carried over from an earlier one', () => {
  const share = (n: number) => n.toString(16).padStart(128, '0');
  const db = fakeDb([
    ...[1, 2, 3].map((seat) => ({
      name: 'seat_carried_over',
      topics: [seat],
      data: { account: `GACCOUNT${seat}`, node: `GNODE${seat}`, name: `Custodian ${seat}`, independent: seat > 1, epoch: 1, share: share(seat) },
    })),
    { name: 'council_carried_over', topics: [], data: { predecessor: 'COLD', epoch: 1, auditor_id: 1, group_key: share(9) } },
    {
      name: 'requester_carried_over',
      topics: ['GTAX'],
      data: { name: 'Ash Tax Office', kind: 0, country: 'US', accredited_at: 1797500000, predecessor: 'COLD' },
    },
  ]);
  const view = new RegistryView(db, REG, POLICY);

  it('keeps the seats and their key shares', async () => {
    expect(await view.seated()).toEqual([1, 2, 3].map((seat) => ({ seat, account: `GACCOUNT${seat}`, name: `Custodian ${seat}` })));
    expect(await view.keyShares()).toEqual([1, 2, 3].map((seat) => ({ epoch: 1, seat, share: share(seat) })));
  });

  it('keeps each authority, approved on the day it was approved before', async () => {
    expect(await view.requesters()).toEqual([{
      account: 'GTAX', name: 'Ash Tax Office', kind: 'tax_authority', country: 'US', status: 'active',
      accreditedAt: new Date(1797500000 * 1000).toISOString(),
    }]);
  });
});
