import { Link, useParams } from 'react-router-dom';
import { useCouncil, useWarrants } from '../../lib/queries';
import { Empty, Icon, Loading, PageHead, WarrantTag } from '../../ui/kit';
import { Instrument, KIND_LABEL, SealedNotice, SeatDecisions, WarrantLifecycle, WarrantTimeline } from '../../ui/warrant';

export default function WarrantPage() {
  const { id } = useParams();
  const warrants = useWarrants();
  const council = useCouncil();
  if (warrants.isLoading) return <Loading />;
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));
  if (!w) return <Empty icon="doc" title={`Warrant #${id} is not on the log`} action={<Link className="btn sec" to="/public/log">Back to the log</Link>} />;
  return (
    <div className="stack-l">
      <PageHead
        crumb={<Link className="crumb" to="/public/log"><Icon name="back" size={14} />Transparency log</Link>}
        title={`Warrant #${w.id}`}
        meta={<WarrantTag status={w.status} />}
        sub={<>{w.requesterName ?? 'Authority'} · {KIND_LABEL[w.kind]}. Filed, reviewed and disclosed on-chain; what is disclosed goes only to the filing authority.</>}
      />
      <section className="card card-p"><WarrantLifecycle w={w} /></section>
      <SealedNotice w={w} />
      <div className="split">
        <Instrument w={w} />
        <aside className="stack">
          <SeatDecisions w={w} council={council.data} />
          <WarrantTimeline w={w} council={council.data} />
        </aside>
      </div>
    </div>
  );
}
