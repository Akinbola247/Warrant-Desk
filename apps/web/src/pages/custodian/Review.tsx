import { Link, useNavigate } from 'react-router-dom';
import { type Warrant, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { ago, dateTime } from '../../lib/format';
import { Banner, Empty, Icon, Loading, PageHead, Stat, Tabs, Tag, WarrantTag } from '../../ui/kit';
import { KIND_LABEL, Period, Subject, Votes } from '../../ui/warrant';
import { useSeat } from './common';

export default function Review() {
  const ctx = useOrgContext();
  const warrants = useWarrants();
  const nav = useNavigate();
  const { seat, council } = useSeat(ctx);
  const [tab, setTab] = useTab(['mine', 'others', 'decided'] as const, 'mine');
  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  const all = warrants.data?.warrants ?? [];
  const voted = (w: Warrant) => (seat ? w.votes.find((v) => v.seat === seat.seat) : undefined);
  const pending = all.filter((w) => w.status === 'pending');
  const mine = pending.filter((w) => !voted(w));
  const others = pending.filter((w) => voted(w));
  const decided = all.filter((w) => w.status !== 'pending');
  const list = tab === 'mine' ? mine : tab === 'others' ? others : decided;
  const base = `/org/${ctx.org.id}/review`;
  const oldest = mine.length ? mine.reduce((a, b) => (a.filedAt < b.filedAt ? a : b)) : undefined;

  return (
    <div className="stack-l">
      <PageHead
        title="Review queue"
        sub="Approve only what the legal instrument supports: the right authority, the right account, the right period. Your vote and note are public, signed by your organization’s account."
        meta={seat ? <Tag tone="mut">Seat {seat.seat}</Tag> : undefined}
      />
      {!seat && council.data && <Banner tone="warn" icon="key" title="Your organization does not hold a seat">It cannot vote until the operator seats it and you accept the seat.</Banner>}
      {seat && !seat.custodian?.accepted && <Banner tone="warn" icon="key" title={`Seat ${seat.seat} is not accepted yet`} action={<Link className="btn sm pri" to={`/org/${ctx.org.id}/council`}>Accept the seat</Link>}>Accept it before you can vote.</Banner>}

      <div className="stats">
        <Stat label="Needs your decision" value={mine.length} icon="inbox" hint={oldest ? `Oldest filed ${ago(oldest.filedAt)}` : 'Nothing waiting'} />
        <Stat label="Waiting on other custodians" value={others.length} icon="hourglass" />
        <Stat label="Approved by the council" value={all.filter((w) => ['approved', 'disclosed', 'expired'].includes(w.status)).length} icon="check" />
        <Stat label="Rejected by the council" value={all.filter((w) => w.status === 'rejected').length} icon="x" />
      </div>

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['mine', 'Needs your decision', mine.length], ['others', 'Waiting on others', others.length], ['decided', 'Decided', decided.length]]} value={tab} onChange={setTab} />
        </div>
        {warrants.isLoading ? <Loading /> : !list.length ? (
          <Empty icon={tab === 'mine' ? 'checkCircle' : 'inbox'} title={tab === 'mine' ? 'Nothing needs your decision' : 'Nothing here'}>
            {tab === 'mine' ? 'New warrants appear here the moment an authority files them. You are also told by email.' : tab === 'others' ? 'Warrants you have voted on wait here for a second custodian.' : 'Warrants the council has decided, and those withdrawn or expired.'}
          </Empty>
        ) : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Warrant</th><th>Authority</th><th>Account</th><th>Period</th><th>Custodians</th><th>{tab === 'decided' ? 'Outcome' : 'Your vote'}</th><th className="right">Filed</th></tr></thead>
              <tbody>
                {list.map((w) => {
                  const v = voted(w);
                  return (
                    <tr key={w.id} className="click" onClick={() => nav(`${base}/${w.id}`)}>
                      <th><Link className="rowlink" to={`${base}/${w.id}`} onClick={(e) => e.stopPropagation()}>#{w.id}</Link><span className="sub">{w.reference || '—'}</span></th>
                      <td>{w.requesterName ?? 'Authority'}<span className="sub">{KIND_LABEL[w.kind]}</span></td>
                      <td><span className="row-s"><Subject w={w} />{w.violation && <Tag tone="bad" icon="alert">Jurisdiction</Tag>}</span></td>
                      <td className="small"><Period w={w} /><span className="sub">{Math.round((w.to - w.from) / 86400)} days</span></td>
                      <td><Votes w={w} /></td>
                      <td>
                        {tab === 'decided' ? <WarrantTag status={w.status} /> : v ? <Tag tone={v.approve ? 'ok' : 'bad'} icon={v.approve ? 'check' : 'x'}>{v.approve ? 'Approved' : 'Rejected'}</Tag> : <span className="btn sm pri" style={{ pointerEvents: 'none' }}>Review <Icon name="arrow" size={13} /></span>}
                      </td>
                      <td className="right small muted nowrap" title={dateTime(w.filedAt)}>{ago(w.filedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
