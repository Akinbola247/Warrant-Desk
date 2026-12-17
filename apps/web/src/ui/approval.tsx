/** Where an authority stands on the way to being allowed to file warrants. */
import { type Proposal, type Requester, useCouncil, useProposals, useRequesters, useRules } from '../lib/queries';
import { plural, unixDateTime } from '../lib/format';
import { scopeRule } from '../lib/scope';
import { Track, type TrackStep } from './kit';

/** How the registry numbers the kinds of authority. */
export const KIND_INDEX = { tax_authority: 0, financial_regulator: 1, court: 2, law_enforcement: 3 } as const;

/** The authority's approval, and the open proposal for it while there is one. */
export function useApproval(account?: string) {
  const requesters = useRequesters();
  const proposals = useProposals();
  const pending = proposals.data?.proposals.find((p) => {
    const a = p.action as [string, string?];
    return a[0] === 'AccreditRequester' && a[1] === account && (p.status === 'open' || p.status === 'queued');
  });
  return {
    loading: requesters.isPending,
    failed: requesters.isError && !requesters.data,
    retry: () => void requesters.refetch(),
    requester: account ? requesters.data?.requesters.find((r) => r.account === account) : undefined,
    pending,
  };
}

/** What an approved authority may ask for in its country. */
export function useAllowed(r?: Requester) {
  const rules = useRules();
  return { loading: rules.isPending, rule: r ? scopeRule(rules.data, r.country, KIND_INDEX[r.kind]) : undefined };
}

export function ApprovalTrack({ hasAccount, pending, approved }: { hasAccount: boolean; pending?: Proposal; approved?: Requester }) {
  const wait = useCouncil().data?.delays.accreditation;
  const yes = pending?.votes.filter((v) => v.approve).length ?? 0;
  const queued = pending?.status === 'queued';
  const over = queued && (pending!.executableAt ?? Infinity) * 1000 <= Date.now();
  const steps: TrackStep[] = [
    { title: 'Create your account', state: hasAccount ? 'done' : 'now', detail: hasAccount ? 'Done' : 'An owner or admin does this' },
    { title: 'Warrant Desk proposes you', state: approved || pending ? 'done' : hasAccount ? 'now' : 'todo', detail: pending ? `Proposal #${pending.id}` : approved ? 'Done' : 'After checking the papers you add' },
    { title: 'Custodians vote', state: approved || queued ? 'done' : pending ? 'now' : 'todo', detail: approved || queued ? '2 of 3 approved' : pending ? `${yes} of 2 approvals so far` : 'Two of three must approve' },
    { title: 'Public waiting period', state: approved ? 'done' : queued ? 'now' : 'todo', detail: approved ? 'Over' : queued ? (over ? 'Over. Warrant Desk applies it next' : `Until ${unixDateTime(pending!.executableAt!)}`) : wait === undefined ? undefined : wait === 0 ? 'None on this network' : plural(Math.round(wait / 86_400), 'day') },
    { title: approved ? 'Approved to file' : 'You can file', state: approved?.status === 'suspended' ? 'bad' : approved ? 'done' : 'todo', detail: approved?.status === 'suspended' ? 'Suspended' : approved ? undefined : 'We will email you' },
  ];
  return <Track steps={steps} />;
}
