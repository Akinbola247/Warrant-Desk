import { type Warrant, useOrg, useWarrants } from '../../lib/queries';
import { date, periodOf, plural } from '../../lib/format';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { Btn, Empty, Failed, Head, Loading, Note, Row, Rows, Seats, Tabs, Tag, Track, WarrantTag } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL } from '../../ui/warrant';
import { useSeat } from './common';

export default function Review() {
  const ctx = useOrgContext();
  const warrants = useWarrants();
  const detail = useOrg(ctx?.org.id ?? '');
  const { seat, council } = useSeat(ctx);
  const [tab, setTab] = useTab(['mine', 'others', 'decided'] as const, 'mine');
  if (!ctx) return <NotFound />;
  const base = `/org/${ctx.org.id}`;
  const head = <Head title="Reviews" sub={`Warrants that need a decision from ${ctx.org.legal_name}.`} />;
  if (warrants.isPending || council.isPending) return <>{head}<Loading lines={6} /></>;
  if (!warrants.data || !council.data) return <>{head}<Failed what="The reviews could not be loaded" retry={() => { void warrants.refetch(); void council.refetch(); }} /></>;

  const all = warrants.data.warrants;
  const forming = council.data.phase === 'forming';
  if (!seat) {
    const node = Boolean(detail.data?.organization.node_address);
    const steps = [Boolean(ctx.account), node, false, false];
    return (
      <>
        {head}
        <section className="setup">
          <div className="sec-h"><div><h2>Getting ready to decide warrants</h2><p>{steps.filter(Boolean).length} of 4 done</p></div>{ctx.isAdmin && (!ctx.account ? <Btn sm kind="pri" to={base}>Create the account</Btn> : !node && <Btn sm kind="pri" to={`${base}/node`}>Switch on your node</Btn>)}</div>
          <Track steps={[
            { title: 'Create your account', detail: ctx.account ? 'Done' : 'An owner or admin does this', state: ctx.account ? 'done' : 'now' },
            { title: 'Switch on your node', detail: node ? 'Done' : 'One click, once the account exists', state: node ? 'done' : ctx.account ? 'now' : 'todo' },
            { title: 'Take a seat', detail: forming ? 'Warrant Desk does this. No action for you' : 'Takes a vote by the current custodians', state: node && ctx.account ? 'now' : 'todo' },
            { title: 'Get your key share', detail: 'Automatic', state: 'todo' },
          ]} />
        </section>
      </>
    );
  }
  if (forming) {
    const empty = council.data.seats.filter((s) => !s.custodian).length;
    return <>{head}<Empty icon="clock" title="Warrants can’t be decided yet" action={<Btn to={`${base}/council`}>See the council</Btn>}>{empty ? `${plural(empty, 'seat is', 'seats are')} still empty. When all three are filled, the nodes create the key together and reviews start.` : 'The three nodes are creating the key together. Reviews start when it is ready.'} We will email you.</Empty></>;
  }

  const vote = (w: Warrant) => w.votes.find((v) => v.seat === seat.seat);
  const open = all.filter((w) => w.status === 'pending').sort((a, b) => a.filedAt.localeCompare(b.filedAt));
  const lists = { mine: open.filter((w) => !vote(w)), others: open.filter(vote), decided: all.filter((w) => w.status !== 'pending') };
  const list = lists[tab];
  return (
    <>
      {head}
      {!seat.custodian?.accepted && <Note tone="warn" title="Your organization has not accepted its seat yet" action={<Btn sm to={`${base}/council`}>Open Council</Btn>}>You can vote once it has.</Note>}
      <Tabs value={tab} onChange={setTab} tabs={[['mine', 'Needs you', lists.mine.length], ['others', 'Waiting on others', lists.others.length], ['decided', 'Decided', lists.decided.length]]} />
      <div data-tour="queue">
        {list.length ? (
          <Rows>
            {list.map((w) => {
              const p = periodOf(w);
              const yes = w.votes.filter((v) => v.approve).length;
              const mine = vote(w);
              return (
                <Row key={w.id} icon="scale" tone={tab === 'mine' ? 'warn' : undefined} title={`#${w.id}, ${w.requesterName ?? 'an authority'}`} to={`${base}/review/${w.id}`} right={<><Seats votes={w.votes} />{w.status === 'pending' ? <Tag tone="warn">{yes} of 2 approvals</Tag> : <WarrantTag status={w.status} />}</>}>
                  {KIND_LABEL[w.kind]}. {plural(p.days, 'day')}, {p.from} to {p.to}. Filed {date(w.filedAt)}{mine && `. You ${mine.approve ? 'approved' : 'refused'}`}{w.violation && '. The account was in another country'}
                </Row>
              );
            })}
          </Rows>
        ) : (
          <Empty icon="checkc" title={tab === 'mine' ? 'Nothing needs your decision' : 'Nothing here'} action={tab !== 'decided' && lists.decided.length > 0 && <Btn onClick={() => setTab('decided')}>See past decisions</Btn>}>
            {tab === 'mine' ? 'When an authority files a warrant it appears here and we email every owner and admin.' : tab === 'others' ? 'Warrants you have voted on appear here until another custodian decides.' : 'Warrants the custodians have decided are kept here.'}
          </Empty>
        )}
      </div>
    </>
  );
}
