import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { type Seen, plan } from './upkeep.js';

const DAY = 17_280;
const entry = (label: string, liveUntil: number | null): Seen => ({
  key: xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, label.charCodeAt(0)) })),
  kind: 'code',
  label,
  liveUntil,
});

describe('ledger upkeep plan', () => {
  const latest = 1_000_000;
  it('restores archived entries, extends those due within 30 days, and leaves the rest', () => {
    const seen = [
      entry('archived', null),
      entry('expired', latest - 1),
      entry('soon', latest + 4 * DAY),
      entry('edge', latest + 30 * DAY - 1),
      entry('fine', latest + 30 * DAY),
      entry('far', latest + 120 * DAY),
    ];
    const p = plan(seen, latest);
    expect(p.restore.map((s) => s.label)).toEqual(['archived', 'expired']);
    expect(p.extend.map((s) => s.label)).toEqual(['soon', 'edge']);
  });
});
