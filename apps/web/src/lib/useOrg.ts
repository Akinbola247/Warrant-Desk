import { useParams } from 'react-router-dom';
import type { AccountRow, Me, Membership } from './client';
import { useMe } from './queries';

export interface OrgContext {
  me: Me;
  org: Membership;
  /** The organization's smart account, when it has one. */
  account?: AccountRow;
  /** Whether this person's passkey controls the organization's account. */
  canSign: boolean;
  isAdmin: boolean;
}

/** The organization in the URL, from the person's memberships. */
export function useOrgContext(): OrgContext | undefined {
  const { orgId } = useParams();
  const me = useMe().data;
  const org = me?.organizations.find((o) => o.id === orgId);
  if (!me || !org) return undefined;
  const account = me.accounts.find((a) => a.org_id === org.id);
  return {
    me,
    org,
    account,
    canSign: Boolean(account && account.status === 'deployed' && me.passkeys.some((p) => p.credential_id === account.credential_id)),
    isAdmin: org.role === 'owner' || org.role === 'admin',
  };
}
