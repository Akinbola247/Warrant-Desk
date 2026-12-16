import { Link, useNavigate } from 'react-router-dom';
import { type Proposal, type Warrant, useCouncil, useProposals, useRequesters, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { ago, dateTime, unixDate, unixDateTime } from '../../lib/format';
import { Banner, Empty, Icon, type LifeStep, Lifecycle, Loading, PageHead, Stat, Tabs, Tag, WarrantTag } from '../../ui/kit';
import { KIND_LABEL, Period, Subject, Votes } from '../../ui/warrant';

/** The authority's accreditation, and the proposal for it while one is pending. */
export function useAccreditation(account?: string) {
  const requesters = useRequesters();
  const proposals = useProposals();
  const pending = proposals.data?.proposals.find((p) => {
    const a = p.action as [string, string?];
    return a[0] === 'AccreditRequester' && a[1] === account && (p.status === 'open' || p.status === 'queued');
  });
  return { loading: requesters.isLoading, requester: requesters.data?.requesters.find((r) => r.account === account), pending };
}

/** Where an authority's accreditation stands, step by step. */
export function AccreditationSteps({ hasAccount, pending, accredited }: { hasAccount: boolean; pending?: Proposal; accredited: boolean }) {
  const council = useCouncil();
  const wait = council.data?.delays.accreditation;
  const approvals = pending?.votes.filter((v) => v.approve).length ?? 0;
  const queued = pending?.status === 'queued';
  const due = queued && (pending!.executableAt ?? Infinity) * 1000 <= Date.now();
  const before = wait === undefined ? undefined : wait === 0 ? 'None in this demo' : `${Math.round(wait / 86_400)} days`;
  const steps: LifeStep[] = [
    { label: 'Organization account', state: hasAccount ? 'done' : 'now', detail: hasAccount ? 'On Stellar' : 'Create it first' },
    { label: 'Proposed by the operator', state: accredited || pending ? 'done' : hasAccount ? 'now' : 'todo', detail: pending ? `Proposal #${pending.id}` : accredited ? undefined : 'With your dossier' },
    { label: 'Custodian approval', state: accredited || queued ? 'done' : pending ? 'now' : 'todo', detail: accredited || queued ? '2 of 3 approved' : pending ? `${approvals} of 2 approvals` : undefined },
    { label: 'Public waiting period', state: accredited ? 'done' : queued ? 'now' : 'todo', detail: queued ? (due ? 'Over: awaiting execution' : `Until ${unixDateTime(pending!.executableAt!)}`) : before },
    { label: 'Accredited', state: accredited ? 'done' : 'todo' },
  ];
  return <Lifecycle steps={steps} />;
}

/** One sentence on accreditation, for places with less room. */
export function AccreditationProgress({ pending }: { pending?: Proposal }) {
  const council = useCouncil();
  const wait = council.data?.delays.accreditation;
  if (!pending) return wait === 0
    ? <>The operator proposes your authority with its dossier; two of three custodians must approve. This demo has no waiting period after that, so it can be executed at once. The wait returns before the product is offered to users. Nothing has been proposed yet.</>
    : <>The operator proposes your authority with its dossier; two of three custodians must approve, and it takes effect after a public waiting period. Nothing has been proposed yet.</>;
  const approvals = pending.votes.filter((v) => v.approve).length;
  if (pending.status === 'open') return <>Proposal <Link to="/public/council">#{pending.id}</Link> is with the custodians: {approvals} of 2 approvals so far.</>;
  const at = pending.executableAt ?? 0;
  return at * 1000 <= Date.now()
    ? <>The custodians approved proposal <Link to="/public/council">#{pending.id}</Link>; it takes effect when the operator executes it.</>
    : <>The custodians approved proposal <Link to="/public/council">#{pending.id}</Link>. It can take effect from {unixDateTime(at)}.</>;
}

const ACTIVE = ['pending', 'approved'];

export function WarrantTable({ list, base, empty }: { list: Warrant[]; base: string; empty: React.ReactNode }) {
  const nav = useNavigate();
  if (!list.length) return <>{empty}</>;
  return (
    <div className="scroll-x">
      <table className="t">
        <thead><tr><th>Warrant</th><th>Account</th><th>Period</th><th>Custodians</th><th>Status</th><th className="right">Filed</th></tr></thead>
        <tbody>
          {list.map((w) => (
            <tr key={w.id} className="click" onClick={() => nav(`${base}/${w.id}`)}>
              <th><Link className="rowlink" to={`${base}/${w.id}`} onClick={(e) => e.stopPropagation()}>#{w.id}</Link><span className="sub">{w.reference || '—'}</span></th>
              <td><Subject w={w} /></td>
              <td className="small"><Period w={w} /></td>
              <td><Votes w={w} /></td>
              <td><WarrantTag status={w.status} />{w.status === 'approved' && w.expiresAt && <span className="sub">collect by {unixDate(w.expiresAt)}</span>}</td>
              <td className="right small muted nowrap" title={dateTime(w.filedAt)}>{ago(w.filedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Warrants() {
  const ctx = useOrgContext();
  const warrants = useWarrants();
  const council = useCouncil();
  const acc = useAccreditation(ctx?.account?.address);
  const [tab, setTab] = useTab(['active', 'closed', 'all'] as const, 'active');
  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  const mine = warrants.data?.warrants.filter((w) => w.requester === ctx.account?.address) ?? [];
  const base = `/org/${ctx.org.id}`;
  const active = mine.filter((w) => ACTIVE.includes(w.status));
  const closed = mine.filter((w) => !ACTIVE.includes(w.status));
  const shown = tab === 'active' ? active : tab === 'closed' ? closed : mine;
  const canFile = acc.requester?.status === 'active' && council.data?.phase !== 'forming' && ctx.canSign;
  const count = (s: string) => mine.filter((w) => w.status === s).length;

  return (
    <div className="stack-l">
      <PageHead
        title="Warrants"
        sub={<>Filed by {ctx.org.legal_name}{acc.requester ? <> · {KIND_LABEL[acc.requester.kind]} in {acc.requester.country}</> : null}. Each covers one account and one period, and needs two of three custodians.</>}
        actions={canFile ? <Link className="btn pri" to={`${base}/warrants/new`}><Icon name="plus" size={16} />File a warrant</Link> : <button className="btn pri" disabled title="Filing opens once your authority is accredited and the council is active"><Icon name="plus" size={16} />File a warrant</button>}
      />

      {acc.loading ? null : !acc.requester ? (
        <section className="card card-p stack">
          <div className="between">
            <div className="stack-xs"><h3>Accreditation</h3><span className="small muted">Your authority can file once two of three custodians accredit it and the public waiting period ends.</span></div>
            <Tag tone={acc.pending ? 'info' : 'mut'} icon={acc.pending ? 'hourglass' : undefined}>{acc.pending ? (acc.pending.status === 'queued' ? 'Approved, in waiting period' : 'With the custodians') : 'Not accredited'}</Tag>
          </div>
          <AccreditationSteps hasAccount={Boolean(ctx.account)} pending={acc.pending} accredited={false} />
          {!ctx.account && <span className="small">An owner or admin creates the account on the <Link to={base}>organization page</Link>; that account is what custodians accredit.</span>}
        </section>
      ) : acc.requester.status === 'suspended' ? (
        <Banner tone="bad" icon="pause" title="Your authority is suspended">{acc.requester.suspension}. Reinstatement takes a new accreditation approved by the custodians.</Banner>
      ) : council.data?.phase === 'forming' ? (
        <Banner tone="info" icon="users" title="The custodian council is still forming">Filing opens when the custodians have generated the auditor key.</Banner>
      ) : !ctx.canSign ? (
        <Banner tone="warn" icon="key" title="You can’t sign for your authority yet">The officer who created the authority’s account can give you access on the organization page.</Banner>
      ) : null}

      <div className="stats">
        <Stat label="Awaiting custodians" value={count('pending')} icon="hourglass" />
        <Stat label="Ready to collect" value={count('approved')} icon="docCheck" hint={count('approved') ? 'Approvals expire: collect them in time' : undefined} />
        <Stat label="Disclosed" value={count('disclosed')} icon="check" />
        <Stat label="Rejected, withdrawn or expired" value={count('rejected') + count('withdrawn') + count('expired')} icon="x" />
      </div>

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['active', 'Active', active.length], ['closed', 'Closed', closed.length], ['all', 'All', mine.length]]} value={tab} onChange={setTab} />
        </div>
        {warrants.isLoading ? <Loading /> : (
          <WarrantTable
            list={shown}
            base={`${base}/warrants`}
            empty={<Empty icon="doc" title={tab === 'active' ? 'No active warrants' : 'Nothing here yet'} action={canFile && tab !== 'closed' ? <Link className="btn sm pri" to={`${base}/warrants/new`}><Icon name="plus" size={14} />File a warrant</Link> : undefined}>
              {tab === 'active' ? 'Warrants you file appear here while custodians review them and until you collect the disclosure.' : 'Disclosed, rejected, withdrawn and expired warrants are kept here.'}
            </Empty>}
          />
        )}
      </section>
    </div>
  );
}
