import { useCouncil } from '../../lib/queries';
import type { OrgContext } from '../../lib/useOrg';

/** The council seat this custodian organization holds, if any. */
export function useSeat(ctx?: OrgContext) {
  const council = useCouncil();
  const seat = council.data?.seats.find((s) => s.custodian && s.custodian.account === ctx?.account?.address);
  return { council, seat };
}
