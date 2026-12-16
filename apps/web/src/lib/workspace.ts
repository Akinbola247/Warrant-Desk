/**
 * Workspaces: the person themself, and each organization they belong to.
 * The URL decides which one is open; the sidebar shows only its pages.
 */
import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { type Me, type Membership, type OrgKind, api } from './client';
import { useCouncil, useMe, useNotices, useProposals, useWarrants } from './queries';
import { actionParts } from './describe';

export type Workspace = { kind: 'personal'; org?: undefined } | { kind: OrgKind; org: Membership };

export const KIND_LABEL: Record<OrgKind | 'personal', string> = {
  personal: 'Personal',
  business: 'Business',
  authority: 'Authority',
  custodian: 'Custodian',
  operator: 'Operator',
};

export function workspaceFor(me: Me | null | undefined, pathname: string): Workspace {
  const m = /^\/(?:org|operator)\/([^/]+)/.exec(pathname);
  const org = m && me?.organizations.find((o) => o.id === m[1]);
  return org ? { kind: org.kind, org } : { kind: 'personal' };
}

export function useWorkspace(): Workspace {
  const me = useMe().data;
  const { pathname } = useLocation();
  return useMemo(() => workspaceFor(me, pathname), [me, pathname]);
}

/** Where a workspace opens: its main queue. */
export function homeOf(ws: Workspace): string {
  if (ws.kind === 'personal') return '/home';
  const id = ws.org.id;
  return { operator: `/operator/${id}`, authority: `/org/${id}/warrants`, custodian: `/org/${id}/review`, business: `/org/${id}/wallet` }[ws.kind];
}

export interface NavItem { to: string; label: string; /** Shorter label for the public header, where the full name does not fit. */ short?: string; icon: string; end?: boolean; badge?: number }

export function navFor(ws: Workspace, badges: Record<string, number> = {}): NavItem[] {
  if (ws.kind === 'personal') {
    return [
      { to: '/home', label: 'Overview', icon: 'home' },
      { to: '/wallet', label: 'Wallet', icon: 'wallet' },
      { to: '/access', label: 'Access to my records', icon: 'eye', badge: badges.notices },
      { to: '/verify', label: 'Identity', icon: 'scan' },
      { to: '/security', label: 'Passkeys and accounts', icon: 'fingerprint' },
    ];
  }
  const id = ws.org.id;
  const base = `/org/${id}`;
  const settings: NavItem = { to: base, label: 'Organization', icon: 'settings', end: true };
  switch (ws.kind) {
    case 'operator':
      return [
        { to: `/operator/${id}`, label: 'Overview', icon: 'activity', end: true, badge: badges.operator },
        { to: `/operator/${id}/organizations`, label: 'Organizations', icon: 'building', badge: badges.kyb },
        { to: `/operator/${id}/council`, label: 'Council and rules', icon: 'users', badge: badges.executable },
        { to: `/operator/${id}/enforcement`, label: 'Enforcement', icon: 'ban' },
        { to: `/operator/${id}/audit`, label: 'Staff audit trail', icon: 'list' },
        settings,
      ];
    case 'authority':
      return [
        { to: `${base}/warrants`, label: 'Warrants', icon: 'doc', end: true, badge: badges[`collect:${id}`] },
        settings,
      ];
    case 'custodian':
      return [
        { to: `${base}/review`, label: 'Review queue', icon: 'inbox', badge: badges[`review:${id}`] },
        { to: `${base}/council`, label: 'Council', icon: 'users', badge: badges[`council:${id}`] },
        { to: `${base}/node`, label: 'Node', icon: 'server' },
        settings,
      ];
    case 'business':
      return [
        { to: `${base}/wallet`, label: 'Wallet', icon: 'wallet' },
        { to: `${base}/payroll`, label: 'Payroll', icon: 'payroll' },
        settings,
      ];
  }
}

export const PUBLIC_NAV: NavItem[] = [
  { to: '/public/log', label: 'Transparency log', short: 'Public log', icon: 'archive' },
  { to: '/public/council', label: 'Custodian council', short: 'Council', icon: 'users' },
  { to: '/public/authorities', label: 'Authorities', icon: 'landmark' },
  { to: '/public/refusals', label: 'Refusals', icon: 'ban' },
  { to: '/public/deny-list', label: 'Deny list', icon: 'xCircle' },
  { to: '/public/rules', label: 'Rules by country', short: 'Rules', icon: 'globe' },
];

export interface Attention {
  id: string;
  /** The organization it belongs to, or none for the person. */
  org?: Membership;
  tone: 'warn' | 'info' | 'bad' | 'brand';
  icon: string;
  title: string;
  detail?: string;
  to: string;
  cta: string;
}

/**
 * Everything waiting on this person, across every workspace: what the
 * sidebar counts and the overview lists first.
 */
export function useAttention() {
  const me = useMe().data;
  const warrants = useWarrants();
  const council = useCouncil();
  const proposals = useProposals();
  const notices = useNotices();
  const operator = me?.organizations.find((o) => o.kind === 'operator');
  const custodian = me?.organizations.some((o) => o.kind === 'custodian');
  const authority = me?.organizations.some((o) => o.kind === 'authority');
  const kyb = useQuery({
    queryKey: ['op-kyb'],
    enabled: Boolean(operator),
    queryFn: () => api<{ pending: { org_id: string; legal_name: string }[] }>('/operator/kyb'),
    refetchInterval: 30_000,
  });

  const work = useMemo(() => {
    const items: Attention[] = [];
    const badges: Record<string, number> = {};
    if (!me) return { items, badges };
    const bump = (k: string, n = 1) => (badges[k] = (badges[k] ?? 0) + n);
    const now = Date.now() / 1000;

    const unread = notices.data?.notifications.filter((n) => !n.read_at) ?? [];
    if (unread.length) {
      bump('notices', unread.length);
      items.push({ id: 'notices', tone: 'warn', icon: 'bell', title: unread.length === 1 ? unread[0].title : `${unread.length} unread notices about your records`, to: '/access', cta: 'Read' });
    }
    if (me.verification.status === 'not_started' || me.verification.status === 'retry') {
      items.push({ id: 'verify', tone: 'brand', icon: 'scan', title: me.verification.status === 'retry' ? 'Your identity verification needs another try' : 'Verify your identity', detail: 'Raises the monthly limit above 500 USDC, and is required to act for a business.', to: '/verify', cta: me.verification.status === 'retry' ? 'Try again' : 'Verify' });
    }

    for (const org of me.organizations) {
      const account = me.accounts.find((a) => a.org_id === org.id);
      const admin = org.role === 'owner' || org.role === 'admin';
      if (!account && admin && org.kind !== 'operator') {
        items.push({ id: `acct:${org.id}`, org, tone: 'brand', icon: 'plus', title: `Create the organization account for ${org.legal_name}`, detail: 'It is how the organization acts on Stellar.', to: `/org/${org.id}`, cta: 'Create' });
      }
      if (org.kind === 'custodian' && account) {
        const seat = council.data?.seats.find((s) => s.custodian?.account === account.address);
        if (seat && !seat.custodian!.accepted) {
          bump(`council:${org.id}`);
          items.push({ id: `seat:${org.id}`, org, tone: 'warn', icon: 'key', title: `Accept seat ${seat.seat} for ${org.legal_name}`, detail: 'Your node joins the key generation once you do.', to: `/org/${org.id}/council`, cta: 'Accept' });
        }
        if (seat?.custodian?.accepted) {
          const toVote = (warrants.data?.warrants ?? []).filter((w) => w.status === 'pending' && !w.votes.some((v) => v.seat === seat.seat));
          if (toVote.length) {
            bump(`review:${org.id}`, toVote.length);
            for (const w of toVote.slice(0, 5)) {
              items.push({ id: `w:${org.id}:${w.id}`, org, tone: 'warn', icon: 'scale', title: `Warrant #${w.id} from ${w.requesterName ?? 'an authority'} awaits your decision`, detail: w.reference, to: `/org/${org.id}/review/${w.id}`, cta: 'Review' });
            }
          }
          const props = (proposals.data?.proposals ?? []).filter((p) => p.status === 'open' && !p.votes.some((v) => v.seat === seat.seat));
          if (props.length) {
            bump(`council:${org.id}`, props.length);
            items.push({ id: `p:${org.id}`, org, tone: 'info', icon: 'users', title: props.length === 1 ? `Proposal #${props[0].id} needs your vote` : `${props.length} council proposals need your vote`, to: `/org/${org.id}/council`, cta: 'Vote' });
          }
        }
        const nominated = (proposals.data?.proposals ?? []).filter((p) => {
          const [tag, v] = actionParts(p.action);
          return tag === 'ReplaceCustodian' && (v[0] as { account?: string })?.account === account.address && !p.nomineeAccepted && (p.status === 'open' || p.status === 'queued');
        });
        for (const p of nominated) {
          bump(`council:${org.id}`);
          items.push({ id: `nom:${p.id}`, org, tone: 'warn', icon: 'key', title: `${org.legal_name} is nominated for a seat in proposal #${p.id}`, to: `/org/${org.id}/council`, cta: 'Accept' });
        }
      }
      if (org.kind === 'authority' && account) {
        const ready = (warrants.data?.warrants ?? []).filter((w) => w.requester === account.address && w.status === 'approved');
        if (ready.length) {
          bump(`collect:${org.id}`, ready.length);
          for (const w of ready) items.push({ id: `c:${w.id}`, org, tone: 'info', icon: 'docCheck', title: `Warrant #${w.id} is approved: collect the disclosure`, detail: w.expiresAt ? `Usable until ${new Date(w.expiresAt * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : undefined, to: `/org/${org.id}/warrants/${w.id}`, cta: 'Collect' });
        }
      }
      if (org.kind === 'operator') {
        const pending = kyb.data?.pending ?? [];
        if (pending.length) {
          bump('kyb', pending.length);
          bump('operator', pending.length);
          items.push({ id: 'kyb', org, tone: 'warn', icon: 'building', title: pending.length === 1 ? `${pending[0].legal_name} is waiting for business verification` : `${pending.length} businesses are waiting for verification`, to: `/operator/${org.id}/organizations?tab=kyb`, cta: 'Review' });
        }
        const executable = (proposals.data?.proposals ?? []).filter((p) => p.status === 'queued' && (p.executableAt ?? Infinity) <= now);
        if (executable.length) {
          bump('executable', executable.length);
          bump('operator', executable.length);
          items.push({ id: 'exec', org, tone: 'info', icon: 'check', title: executable.length === 1 ? `Proposal #${executable[0].id} has cleared its timelock: put it into effect` : `${executable.length} proposals have cleared their timelock`, to: `/operator/${org.id}/council?tab=proposals`, cta: 'Execute' });
        }
        if (council.data?.phase === 'forming') {
          const seated = council.data.seats.filter((s) => s.custodian).length;
          items.push({ id: 'forming', org, tone: 'info', icon: 'users', title: `The custodian council is forming: ${seated} of 3 seats filled`, detail: 'Seat three custodians, at least two independent of the operator.', to: `/operator/${org.id}/council`, cta: 'Open' });
        }
      }
    }
    return { items, badges };
  }, [me, warrants.data, council.data, proposals.data, notices.data, kyb.data]);

  const sources = [notices, ...(custodian || authority ? [warrants] : []), ...(operator || custodian ? [council, proposals] : []), ...(operator ? [kyb] : [])];
  return {
    ...work,
    pending: sources.some((query) => query.isPending),
    incomplete: sources.some((query) => query.isError),
  };
}
