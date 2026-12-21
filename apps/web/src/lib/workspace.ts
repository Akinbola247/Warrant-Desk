/**
 * Workspaces: the person themself, and each organization they belong to.
 * The URL decides which one is open; the sidebar shows only its pages.
 */
import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useApplicationQueue } from './applications';
import { type Me, type Membership, type OrgKind, api } from './client';
import { unixDate } from './format';
import { useCouncil, useMe, useNotices, useProposals, useWarrants } from './queries';
import { actionParts } from './describe';
import type { IconName } from '../ui/icons';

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

let lastPath = '/home';

/** The open workspace. The public record belongs to none, so it keeps the one it was opened from. */
export function useWorkspace(): Workspace {
  const me = useMe().data;
  const { pathname } = useLocation();
  return useMemo(() => {
    if (!pathname.startsWith('/public')) lastPath = pathname;
    return workspaceFor(me, lastPath);
  }, [me, pathname]);
}

/** Where a workspace opens: its main queue. */
export function homeOf(ws: Workspace): string {
  if (ws.kind === 'personal') return '/home';
  const id = ws.org.id;
  return { operator: `/operator/${id}`, authority: `/org/${id}/warrants`, custodian: `/org/${id}/review`, business: `/org/${id}/wallet` }[ws.kind];
}

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  badge?: number;
  /** One line about the page, shown in menus. */
  about?: string;
  /** Starts a new group in the sidebar. */
  sep?: boolean;
}

/** The pages of a workspace. The first four are also the bottom bar on a phone. */
export function navFor(ws: Workspace, badges: Record<string, number> = {}): NavItem[] {
  if (ws.kind === 'personal') {
    return [
      { to: '/home', label: 'Home', icon: 'home', end: true },
      { to: '/access', label: 'Record requests', icon: 'inbox', badge: badges.notices },
      { to: '/verify', label: 'Identity', icon: 'id' },
      { to: '/security', label: 'Passkeys', icon: 'finger' },
      { to: '/developers', label: 'Developers', icon: 'code', sep: true },
      { to: '/organizations/new', label: 'Add an organization', icon: 'plus' },
    ];
  }
  const id = ws.org.id;
  const base = `/org/${id}`;
  const organization: NavItem = { to: base, label: 'Organization', icon: 'org', end: true };
  switch (ws.kind) {
    case 'operator':
      return [
        { to: `/operator/${id}`, label: 'Today', icon: 'sun', end: true },
        { to: `/operator/${id}/organizations`, label: 'Organizations', icon: 'org', badge: badges.kyb },
        { to: `/operator/${id}/council`, label: 'Council and rules', icon: 'scale', badge: badges.executable },
        { to: `/operator/${id}/enforcement`, label: 'Restrictions', icon: 'ban' },
        { to: `/operator/${id}/developers`, label: 'Developer apps', icon: 'code', sep: true },
        { to: `/operator/${id}/audit`, label: 'Staff activity', icon: 'log' },
        { to: base, label: 'Our organization', icon: 'people', end: true },
      ];
    case 'authority':
      return [{ to: `${base}/warrants`, label: 'Warrants', icon: 'scale', badge: badges[`collect:${id}`] }, organization];
    case 'custodian':
      return [
        { to: `${base}/review`, label: 'Reviews', icon: 'scale', badge: badges[`review:${id}`] },
        { to: `${base}/council`, label: 'Council', icon: 'people', badge: badges[`council:${id}`] },
        { to: `${base}/node`, label: 'Node', icon: 'server' },
        organization,
      ];
    case 'business':
      return [
        { to: `${base}/wallet`, label: 'Money', icon: 'wallet' },
        { to: `${base}/payroll`, label: 'Payroll', icon: 'people' },
        organization,
      ];
  }
}

export const PUBLIC_NAV: NavItem[] = [
  { to: '/public/log', label: 'Warrants and events', icon: 'log', about: 'Every request to see records, and what was decided' },
  { to: '/public/council', label: 'Custodians', icon: 'people', about: 'Who holds the key, and how any two approve' },
  { to: '/public/authorities', label: 'Authorities', icon: 'org', about: 'Who is allowed to ask, and about which accounts' },
  { to: '/public/refusals', label: 'Refusals', icon: 'ban', about: 'Requests the network blocked for breaking the rules' },
  { to: '/public/deny-list', label: 'Blocked accounts', icon: 'lock', about: 'Accounts that cannot send, receive or withdraw' },
  { to: '/public/rules', label: 'Rules by country', icon: 'globe', about: 'What authorities may ask for, by country' },
];

/** What is waiting in one organization, for the workspace switcher. */
export const waitingIn = (badges: Record<string, number>, o: { id: string; kind: string }) =>
  (o.kind === 'operator' ? badges.operator ?? 0 : (badges[`review:${o.id}`] ?? 0) + (badges[`council:${o.id}`] ?? 0) + (badges[`collect:${o.id}`] ?? 0));

/** Whether a message is about an authority asking for this person's own records. */
export const aboutMyRecords = (n: { kind: string }) => /^(warrant_(?!to_review)|subject_revealed)/.test(n.kind) && !n.kind.endsWith('_authority');

/** The page a message is about. */
export function noticePath(n: { kind: string; title: string }, me: Me): string {
  const org = (kind: OrgKind) => me.organizations.find((o) => o.kind === kind);
  const id = /#(\d+)/.exec(n.title)?.[1];
  const custodian = org('custodian');
  const operator = org('operator');
  if (aboutMyRecords(n)) return '/access';
  if (n.kind.startsWith('identity_')) return '/verify';
  if (n.kind === 'application_sent') return operator ? `/operator/${operator.id}/organizations?tab=applications` : '/home';
  if (n.kind.startsWith('application_')) return '/organizations/new';
  if (n.kind.startsWith('business_')) {
    const b = me.organizations.find((o) => o.kind === 'business' && n.title.startsWith(o.legal_name)) ?? org('business');
    return b ? `/org/${b.id}?tab=verify` : '/home';
  }
  if ((n.kind === 'warrant_to_review' || n.kind === 'order_added') && custodian) return `/org/${custodian.id}/review${id ? `/${id}` : ''}`;
  if (n.kind.endsWith('_authority')) {
    const a = org('authority');
    return a ? `/org/${a.id}/warrants${id ? `/${id}` : ''}` : id ? `/public/warrants/${id}` : '/home';
  }
  if (/^(proposal_|custodian_|network_)/.test(n.kind)) return custodian ? `/org/${custodian.id}/council` : operator ? `/operator/${operator.id}/council` : '/public/council';
  return '/home';
}

export interface Attention {
  id: string;
  /** The organization it belongs to, or none for the person. */
  org?: Membership;
  tone: 'warn' | 'brand';
  icon: IconName;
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
    queryFn: () => api<{ pending: { org_id: string; legal_name: string }[]; people?: { user_id: string; name: string }[] }>('/operator/kyb'),
    refetchInterval: 30_000,
  });
  const applications = useApplicationQueue(Boolean(operator));

  const work = useMemo(() => {
    const items: Attention[] = [];
    const badges: Record<string, number> = {};
    if (!me) return { items, badges };
    const bump = (k: string, n = 1) => (badges[k] = (badges[k] ?? 0) + n);
    const now = Date.now() / 1000;

    const unread = notices.data?.notifications.filter((n) => !n.read_at && aboutMyRecords(n)) ?? [];
    if (unread.length) {
      bump('notices', unread.length);
      items.push({ id: 'notices', tone: 'warn', icon: 'bell', title: unread.length === 1 ? unread[0].title : `${unread.length} new messages about your records`, to: '/access', cta: 'Read' });
    }
    if (me.verification.status === 'retry') {
      items.push({ id: 'verify', tone: 'warn', icon: 'id', title: 'Your identity check needs another try', detail: me.verification.reason ?? undefined, to: '/verify', cta: 'Try again' });
    }

    for (const org of me.organizations) {
      const account = me.accounts.find((a) => a.org_id === org.id);
      const admin = org.role === 'owner' || org.role === 'admin';
      if (!account && admin && org.kind !== 'operator') {
        items.push({ id: `acct:${org.id}`, org, tone: 'brand', icon: 'plus', title: `Create the account for ${org.legal_name}`, detail: 'The organization uses it to act. The person who creates it becomes its first signer.', to: `/org/${org.id}`, cta: 'Create' });
      }
      if (org.kind === 'custodian' && account) {
        const seat = council.data?.seats.find((s) => s.custodian?.account === account.address);
        if (seat?.custodian?.accepted) {
          const toVote = (warrants.data?.warrants ?? []).filter((w) => w.status === 'pending' && !w.votes.some((v) => v.seat === seat.seat));
          if (toVote.length) {
            bump(`review:${org.id}`, toVote.length);
            for (const w of toVote.slice(0, 5)) {
              items.push({ id: `w:${org.id}:${w.id}`, org, tone: 'warn', icon: 'scale', title: `Warrant #${w.id} from ${w.requesterName ?? 'an authority'} needs your decision`, detail: w.reference, to: `/org/${org.id}/review/${w.id}`, cta: 'Review' });
            }
          }
          const props = (proposals.data?.proposals ?? []).filter((p) => p.status === 'open' && !p.votes.some((v) => v.seat === seat.seat));
          if (props.length) {
            bump(`council:${org.id}`, props.length);
            items.push({ id: `p:${org.id}`, org, tone: 'brand', icon: 'people', title: props.length === 1 ? `Proposal #${props[0].id} needs your vote` : `${props.length} proposals need your vote`, to: `/org/${org.id}/council`, cta: 'Vote' });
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
          for (const w of ready) items.push({ id: `c:${w.id}`, org, tone: 'brand', icon: 'doc', title: `Warrant #${w.id} is approved. Open the records`, detail: w.expiresAt ? `The approval runs out on ${unixDate(w.expiresAt)}` : undefined, to: `/org/${org.id}/warrants/${w.id}`, cta: 'Open' });
        }
      }
      if (org.kind === 'operator') {
        const pending = kyb.data?.pending ?? [];
        if (pending.length) {
          bump('kyb', pending.length);
          bump('operator', pending.length);
          items.push({ id: 'kyb', org, tone: 'warn', icon: 'org', title: pending.length === 1 ? `${pending[0].legal_name} is waiting to be checked` : `${pending.length} businesses are waiting to be checked`, to: `/operator/${org.id}/organizations?tab=kyb`, cta: 'Review' });
        }
        const applied = applications.data?.applications.filter((a) => a.status === 'sent') ?? [];
        if (applied.length) {
          bump('kyb', applied.length);
          bump('operator', applied.length);
          items.push({ id: 'applications', org, tone: 'warn', icon: 'org', title: applied.length === 1 ? `${applied[0].legalName} applied to join` : `${applied.length} organizations applied to join`, to: applied.length === 1 ? `/operator/${org.id}/applications/${applied[0].id}` : `/operator/${org.id}/organizations?tab=applications`, cta: 'Review' });
        }
        const people = kyb.data?.people ?? [];
        if (people.length) {
          bump('kyb', people.length);
          bump('operator', people.length);
          items.push({ id: 'kyc', org, tone: 'warn', icon: 'id', title: people.length === 1 ? `${people[0].name} is waiting for an identity check` : `${people.length} people are waiting for an identity check`, to: `/operator/${org.id}/organizations?tab=people`, cta: 'Review' });
        }
        const executable = (proposals.data?.proposals ?? []).filter((p) => p.status === 'queued' && (p.executableAt ?? Infinity) <= now);
        if (executable.length) {
          bump('executable', executable.length);
          bump('operator', executable.length);
          items.push({ id: 'exec', org, tone: 'brand', icon: 'check', title: executable.length === 1 ? `Proposal #${executable[0].id} has passed and its waiting period is over` : `${executable.length} passed proposals are ready to apply`, to: `/operator/${org.id}/council?tab=proposals`, cta: 'Apply' });
        }
        if (council.data?.phase === 'forming') {
          const seated = council.data.seats.filter((s) => s.custodian).length;
          items.push({ id: 'forming', org, tone: 'brand', icon: 'people', title: `${seated} of 3 custodian seats are filled`, detail: 'Nobody can pay or file until all three are. At least two must be independent.', to: `/operator/${org.id}/council`, cta: 'Open' });
        }
      }
    }
    return { items, badges };
  }, [me, warrants.data, council.data, proposals.data, notices.data, kyb.data, applications.data]);

  const sources = [notices, ...(custodian || authority ? [warrants] : []), ...(operator || custodian ? [council, proposals] : []), ...(operator ? [kyb] : [])];
  return {
    ...work,
    pending: sources.some((query) => query.isPending),
    incomplete: sources.some((query) => query.isError),
  };
}
