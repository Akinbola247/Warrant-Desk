import { useMemo } from 'react';
import { useCouncil, useRequesters } from './queries';

/** Public names of the organizations behind accounts: authorities and custodians. */
export function useNames(): Map<string, string> {
  const requesters = useRequesters().data;
  const council = useCouncil().data;
  return useMemo(() => new Map([
    ...(council?.seats ?? []).flatMap((s) => (s.custodian ? [[s.custodian.account, s.custodian.name] as const] : [])),
    ...(requesters?.requesters ?? []).map((r) => [r.account, r.name] as const),
  ]), [requesters, council]);
}
