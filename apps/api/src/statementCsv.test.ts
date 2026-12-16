/** Report shape for an opened warrant statement (mirrors apps/web disclosure.statementCsv). */
import { describe, expect, it } from 'vitest';
import { statementCsv, type Statement } from '../../web/src/lib/disclosure.js';

describe('statementCsv report', () => {
  it('includes warrant metadata and one row per line', () => {
    const s: Statement = {
      warrant: 7,
      subject: 'CCEV5O6M24KY6HAI2FKZPU2AFJQGHEKVIHW5LHUXV546ESCUDTD4K2VB',
      from: 1765497600,
      to: 1765584000,
      seats: [2, 3],
      scopeHash: 'ab'.repeat(32),
      lines: [
        {
          id: '1',
          at: 1765517231,
          tx: 'd25ec1c55351ebb7',
          kind: 'sent',
          counterparty: 'CADQGGXPP7DLXFD6MGZETIHAJJVIOHGAUDY5FCOZBX52IGE5HMRSVBYH',
          amount: 12_500_000n,
          balanceAfter: 17_500_000n,
        },
        {
          id: '2',
          at: 1765517241,
          tx: '629a17dd9b8794bb',
          kind: 'withdrawn',
          amount: 5_000_000n,
          balanceAfter: 12_500_000n,
        },
      ],
    };
    const csv = statementCsv(s);
    expect(csv).toContain('# warrant,7');
    expect(csv).toContain('# subject,CCEV5O6M');
    expect(csv).toContain('# custodian_seats,2+3');
    expect(csv).toContain('# scope_hash,');
    expect(csv).toContain('amount_usdc');
    expect(csv).toContain('1.2500000');
    expect(csv).toContain('0.5000000');
    expect(csv.split('\n').filter((l) => l && !l.startsWith('#')).length).toBe(3); // header + 2 lines
  });
});
