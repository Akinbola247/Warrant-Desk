import type { ReactNode } from 'react';
import { plural, unixDate } from '../../lib/format';
import { useCouncil, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { ApprovalTrack, useApproval } from '../../ui/approval';
import { Btn, Empty, Failed, Head, Loading, Note, Row, Rows, Sec, Seats, Tabs, WarrantTag } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { Who } from '../../ui/warrant';
import { periodOf } from '../../lib/format';

export default function Warrants() {
  const ctx = useOrgContext();
  const warrants = useWarrants();
  const council = useCouncil();
  const a = useApproval(ctx?.account?.address);
  const [tab, setTab] = useTab(['open', 'closed', 'all'] as const, 'open');
  if (!ctx) return <NotFound />;
  const base = `/org/${ctx.org.id}`;
  const mine = warrants.data?.warrants.filter((w) => w.requester === ctx.account?.address) ?? [];
  const live = mine.filter((w) => w.status === 'pending' || w.status === 'approved');
  const closed = mine.filter((w) => !live.includes(w));
  const list = tab === 'open' ? live : tab === 'closed' ? closed : mine;
  const ready = mine.filter((w) => w.status === 'approved').sort((x, y) => (x.expiresAt ?? 0) - (y.expiresAt ?? 0));
  const canFile = a.requester?.status === 'active' && council.data !== undefined && council.data.phase !== 'forming' && ctx.canSign;

  let note: ReactNode = null;
  if (a.requester?.status === 'suspended') note = <Note tone="bad" title="Your authority is suspended">{a.requester.suspension ? `Reason on the public record: “${a.requester.suspension}”. ` : ''}You cannot file or open records. Filing again needs a new vote by the custodians.</Note>;
  else if (a.requester && !ctx.canSign) note = <Note tone="warn" title="You can look, but not file" action={<Btn sm to={`${base}?tab=signing`}>See who can sign</Btn>}>You need signing access. The person who created the authority’s account can give it to you.</Note>;
  else if (a.requester && council.data?.phase === 'forming') note = <Note tone="info" title="Warrants cannot be decided yet">Three custodians must be in place first. {plural(council.data.seats.filter((s) => s.custodian).length, 'seat is', 'seats are')} filled.</Note>;

  return (
    <>
      <Head title="Warrants" sub={`Requests by ${ctx.org.legal_name} to read an account’s records.`} actions={<Btn kind="pri" icon="plus" tour="file" disabled={!canFile} to={`${base}/warrants/new`}>File a warrant</Btn>} />
      {warrants.isPending || a.loading ? <Loading lines={6} />
        : warrants.isError && !warrants.data ? <Failed what="Your warrants could not be loaded" retry={() => warrants.refetch()} />
          : a.failed ? <Failed what="Your approval could not be checked" retry={a.retry} />
            : !a.requester ? (
              <>
                <section className="setup">
                  <div className="sec-h"><div><h2>Getting approved to file</h2><p>{ctx.account ? 'Custodians vote on every authority. Warrant Desk needs its papers before it can propose you.' : 'Start by creating the authority’s account. Custodians approve that account.'}</p></div>{!ctx.account && ctx.isAdmin && <Btn kind="pri" sm to={base}>Create the account</Btn>}</div>
                  <ApprovalTrack hasAccount={Boolean(ctx.account)} pending={a.pending} />
                </section>
                <Sec title="While you wait">
                  <Rows>
                    {ctx.account && !a.pending && <Row icon="doc" title="Add your authority’s papers" to={`${base}?tab=verify`}>Warrant Desk’s staff and the custodians read them before they decide.</Row>}
                    {ctx.isAdmin && <Row icon="people" title="Invite your colleagues" to={`${base}?tab=people`}>Officers also need signing access before they can file.</Row>}
                    <Row icon="doc" title="Read what you may ask for" to="/public/rules">Longest periods and notice rules for each country.</Row>
                  </Rows>
                </Sec>
              </>
            ) : (
              <>
                {note}
                {ctx.canSign && ready.length > 0 && a.requester.status === 'active' && (
                  <div data-tour="urgent">
                    {ready.slice(0, 3).map((w) => <Note key={w.id} tone="info" title={`Warrant #${w.id} is approved and ready to open`} action={<Btn sm kind="pri" to={`${base}/warrants/${w.id}`}>Open the records</Btn>}>{w.expiresAt ? `Open the records by ${unixDate(w.expiresAt)}. After that the approval runs out and you would have to file again.` : 'Open the records before the approval runs out.'}</Note>)}
                  </div>
                )}
                {!mine.length ? (
                  <Empty icon="scale" title="You haven’t filed a warrant yet" action={<>{canFile && <Btn kind="pri" to={`${base}/warrants/new`}>File your first warrant</Btn>}<Btn to="/public/rules">What you may ask for</Btn></>}>You will need the account’s address, the dates you need, and the signed legal document. Filing is public from the first moment.</Empty>
                ) : (
                  <>
                    <Tabs value={tab} onChange={setTab} tabs={[['open', 'In progress', live.length], ['closed', 'Finished', closed.length], ['all', 'All', mine.length]]} />
                    {list.length ? (
                      <Rows>{list.map((w) => { const p = periodOf(w); return <Row key={w.id} icon="doc" title={`#${w.id}, ${w.reference}`} to={`${base}/warrants/${w.id}`} right={<><Seats votes={w.votes} /><WarrantTag status={w.status} /></>}>{p.from} to {p.to}. Account <Who w={w} /></Row>; })}</Rows>
                    ) : <Empty icon="scale" title={tab === 'open' ? 'Nothing in progress' : 'Nothing finished yet'}>{tab === 'open' ? 'Warrants you file stay here until you open the records.' : 'Opened, refused, withdrawn and expired warrants are kept here.'}</Empty>}
                  </>
                )}
              </>
            )}
    </>
  );
}
