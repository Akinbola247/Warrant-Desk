/**
 * Dates and ledgers. The chain counts time in ledgers, a few seconds each, so
 * a date someone picks becomes the ledger expected around then, and a ledger
 * the chain holds is shown as the date it is expected around. The pace comes
 * from the network itself: the ledgers its RPC server holds, several days'
 * worth, and when they closed.
 */
import { useQuery } from '@tanstack/react-query';
import { chain } from './client';

export interface LedgerClock {
  sequence: number;
  /** When `sequence` closed, in ms. */
  at: number;
  /** Average ms per ledger. */
  perLedger: number;
}

export async function ledgerClock(): Promise<LedgerClock> {
  const { rpc } = await import('@stellar/stellar-sdk');
  const server = new rpc.Server(chain.rpcUrl);
  const latest = await server.getLatestLedger();
  const r = await server.getLedgers({ startLedger: latest.sequence - 1, pagination: { limit: 1 } });
  const span = r.latestLedger - r.oldestLedger;
  const perLedger = span > 0 ? ((r.latestLedgerCloseTime - r.oldestLedgerCloseTime) * 1000) / span : 5000;
  return { sequence: r.latestLedger, at: r.latestLedgerCloseTime * 1000, perLedger };
}

export const useLedgerClock = () => useQuery({ queryKey: ['ledger-clock'], queryFn: ledgerClock, staleTime: 5 * 60_000 });

/** The ledger expected at `date`. */
export const ledgerAt = (c: LedgerClock, date: Date) => c.sequence + Math.ceil((date.getTime() - c.at) / c.perLedger);

/** When `ledger` is expected to close (or closed). */
export const dateOfLedger = (c: LedgerClock, ledger: number) => new Date(c.at + (ledger - c.sequence) * c.perLedger);

/** The last ledger of a chosen day: access "until 31 January" runs through that day. */
export const endOfDayLedger = (c: LedgerClock, day: string) => ledgerAt(c, new Date(`${day}T23:59:59`));
