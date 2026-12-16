import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { useMyWarrants, useNotices } from '../../lib/queries';
import { useTab } from '../../lib/useTab';
import { ago, dateTime } from '../../lib/format';
import { Banner, Empty, Icon, Loading, PageHead, Tabs, Tag, WarrantTag } from '../../ui/kit';
import { KIND_LABEL, Period, Votes } from '../../ui/warrant';

export default function Access() {
  const warrants = useMyWarrants();
  const notices = useNotices();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [tab, setTab] = useTab(['warrants', 'notices'] as const, 'warrants');
  const markRead = async (id: string) => {
    await api(`/me/notifications/${id}/read`, {});
    qc.invalidateQueries({ queryKey: ['notices'] });
  };
  const list = warrants.data?.warrants ?? [];
  const notes = notices.data?.notifications ?? [];
  const unread = notes.filter((n) => !n.read_at).length;
  const active = list.filter((w) => ['pending', 'approved'].includes(w.status)).length;

  return (
    <div className="stack-l">
      <PageHead
        title="Access to my records"
        sub="Every request by an authority to see your transactions. Each needs a legal instrument, covers one account and one period, and needs two of three custodians to approve it."
      />
      {active > 0 && <Banner tone="warn" icon="scale" title={`${active} warrant${active === 1 ? '' : 's'} naming your account ${active === 1 ? 'is' : 'are'} open`}>If you believe a warrant is wrong, you can contest it with the filing authority. Its reference is on the warrant.</Banner>}

      <div className="grid3">
        {[
          ['shield', 'Two of three custodians', 'No single party, including the operator, can open your records.'],
          ['calendar', 'One account, one period', 'An authority sees only what the warrant names, nothing before or after.'],
          ['bell', 'You are told', 'A tax warrant is shown here as soon as it is filed. A financial regulator or a court may seal one for a limited time; it appears here when the seal ends.'],
        ].map(([icon, t, d]) => (
          <div key={t} className="card card-p row" style={{ alignItems: 'flex-start', gap: 12 }}>
            <span className="ic-tile sm brand"><Icon name={icon} size={15} /></span>
            <div><b>{t}</b><p className="small muted" style={{ marginTop: 2 }}>{d}</p></div>
          </div>
        ))}
      </div>

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['warrants', 'Warrants', list.length], ['notices', 'Notices', unread]]} value={tab} onChange={setTab} />
        </div>
        {tab === 'warrants' ? (
          warrants.isLoading ? <Loading /> : !list.length ? (
            <Empty icon="checkCircle" title="No warrant names your accounts">If one is ever filed, you will see it here and be told by email.</Empty>
          ) : (
            <div className="scroll-x">
              <table className="t">
                <thead><tr><th>Warrant</th><th>Authority</th><th>Period</th><th>Custodians</th><th>Status</th><th className="right">Filed</th></tr></thead>
                <tbody>
                  {list.map((w) => (
                    <tr key={w.id} className="click" onClick={() => nav(`/public/warrants/${w.id}`)}>
                      <th><Link className="rowlink" to={`/public/warrants/${w.id}`} onClick={(e) => e.stopPropagation()}>#{w.id}</Link><span className="sub">{w.reference}</span></th>
                      <td>{w.requesterName ?? 'Authority'}<span className="sub">{KIND_LABEL[w.kind]}</span></td>
                      <td className="small nowrap"><Period w={w} /></td>
                      <td><Votes w={w} /></td>
                      <td><WarrantTag status={w.status} /></td>
                      <td className="right small muted nowrap" title={dateTime(w.filedAt)}>{ago(w.filedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : !notes.length ? <Empty icon="bell" title="No notices" /> : (
          <div className="rows">
            {notes.map((n) => (
              <div key={n.id} className="r" style={{ alignItems: 'flex-start' }}>
                <span className={`ic-tile sm ${n.read_at ? '' : 'warn'}`}><Icon name="mail" size={15} /></span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="t1 row-s">{n.title}{!n.read_at && <Tag tone="warn">New</Tag>}</span>
                  <span className="t2" style={{ whiteSpace: 'pre-wrap', color: 'var(--text-2)', marginTop: 4 }}>{n.body}</span>
                  <span className="xs muted" title={dateTime(n.created_at)} style={{ display: 'block', marginTop: 6 }}>{ago(n.created_at)}</span>
                </span>
                {!n.read_at && <button className="btn sm sec" onClick={() => markRead(n.id)}>Mark read</button>}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
