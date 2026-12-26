import { useMemo } from 'react';
import { useCouncil, useRequesters } from './queries';

/** This deployment is testnet. Organization names are shown with (test) so they are not read as real offices. */
export function shownOrgName(name: string) {
  return /\(test\)/i.test(name) ? name : `${name} (test)`;
}

/** Public names of the organizations behind accounts: authorities and custodians. */
export function useNames(): Map<string, string> {
  const requesters = useRequesters().data;
  const council = useCouncil().data;
  return useMemo(() => new Map([
    ...(council?.seats ?? []).flatMap((s) => (s.custodian ? [[s.custodian.account, shownOrgName(s.custodian.name)] as const] : [])),
    ...(requesters?.requesters ?? []).map((r) => [r.account, shownOrgName(r.name)] as const),
  ]), [requesters, council]);
}
