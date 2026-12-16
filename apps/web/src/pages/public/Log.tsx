import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLog, useRequesters, useWarrants } from '../../lib/queries';
import { type Area, describe } from '../../lib/describe';
import { ago, dateTime } from '../../lib/format';
import { chain } from '../../lib/client';
import { useTab } from '../../lib/useTab';
import { AccountLink, Empty, ErrorNote, Icon, Loading, PageHead, SearchInput, Seg, Stat, Tabs, TxLink, WarrantTag } from '../../ui/kit';
import { KIND_LABEL, Period, Subject, Votes } from '../../ui/warrant';

const AREAS: [Area | 'all', string][] = [['all', 'Everything'], ['warrant', 'Warrants'], ['council', 'Council'], ['authority', 'Authorities'], ['rules', 'Rules'], ['account', 'Accounts']];
const AREA_ICON: Record<Area, [string, string]> = {
  warrant: ['scale', 'info'],
  council: ['shield', 'brand'],
  authority: ['landmark', 'warn'],
  rules: ['list', ''],
  account: ['user', 'ok'],
};
type StatusFilter = 'all' | 'pending' | 'open' | 'closed';

export default function Log() {
  const log = useLog();
  const warrants = useWarrants();
  const requesters = useRequesters();
  const nav = useNavigate();
  const [tab, setTab] = useTab(['warrants', 'events'] as const, 'warrants');
  const [area, setArea] = useState<Area | 'all'>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [q, setQ] = useState('');
  const names = useMemo(() => new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r.name])), [requesters.data]);
  const all = warrants.data?.warrants ?? [];
  const entries = (log.data?.entries ?? []).map((e) => ({ e, d: describe(e, names) })).filter((x) => area === 'all' || x.d.area === area);
  const counts = all.reduce<Record<string, number>>((m, w) => ({ ...m, [w.status]: (m[w.status] ?? 0) + 1 }), {});
  const sealed = all.filter((w) => w.subject.sealed && !w.revealed).length;
  const needle = q.trim().toLowerCase();
  const list = all.filter((w) => {
    if (status === 'pending' && w.status !== 'pending') return false;
    if (status === 'open' && !['approved', 'disclosed'].includes(w.status)) return false;
    if (status === 'closed' && !['rejected', 'withdrawn', 'expired'].includes(w.status)) return false;
    if (!needle) return true;
    return [`#${w.id}`, w.requesterName, w.reference, w.subject.named, w.revealed].some((x) => x?.toLowerCase().includes(needle));
  });

  return (
    <div className="stack-l">
      <PageHead
        title="Transparency log"
        sub="Every warrant, vote, disclosure and rule change the contracts record, read straight from Stellar. Anyone can recompute this page from the chain."
        meta={<span className="row-s small muted">Registry <AccountLink id={chain.contracts.registry} /></span>}
      />

      <div className="stats">
        <Stat label="Warrants filed" value={all.length} hint="Each names one account and one period" />
        <Stat label="Awaiting custodians" value={counts.pending ?? 0} hint="Need two of three custodians to approve" />
        <Stat label="Disclosed" value={counts.disclosed ?? 0} hint="Only the filing authority can read the result" />
        <Stat label="Rejected, withdrawn or expired" value={(counts.rejected ?? 0) + (counts.withdrawn ?? 0) + (counts.expired ?? 0)} hint={sealed ? `${sealed} still sealed: the holder is told when the seal ends` : 'No warrant is sealed right now'} />
      </div>

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['warrants', 'Warrants', all.length], ['events', 'All events', log.data?.entries.length]]} value={tab} onChange={setTab} />
        </div>
        {tab === 'warrants' ? (
          <>
            <div className="toolbar">
              <Seg options={[['all', 'All'], ['pending', 'Awaiting'], ['open', 'Approved'], ['closed', 'Closed']]} value={status} onChange={setStatus} label="Status" />
              <span className="grow" />
              <SearchInput value={q} onChange={setQ} placeholder="Warrant, authority, account" />
            </div>
            {warrants.isLoading ? <Loading /> : !list.length ? (
              <Empty icon="scale" title={all.length ? 'No warrant matches' : 'No warrant has been filed yet'}>{all.length ? 'Try another filter.' : 'Filings appear here the moment an accredited authority submits them.'}</Empty>
            ) : (
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>Warrant</th><th>Authority</th><th>Account</th><th>Period</th><th>Custodians</th><th>Status</th><th className="right">Filed</th></tr></thead>
                  <tbody>
                    {list.slice(0, 100).map((w) => (
                      <tr key={w.id} className="click" onClick={() => nav(`/public/warrants/${w.id}`)}>
                        <th><Link className="rowlink" to={`/public/warrants/${w.id}`} onClick={(e) => e.stopPropagation()}>#{w.id}</Link></th>
                        <td>{w.requesterName ?? 'Authority'}<span className="sub">{KIND_LABEL[w.kind]}</span></td>
                        <td><Subject w={w} /></td>
                        <td className="small nowrap"><Period w={w} /></td>
                        <td><Votes w={w} /></td>
                        <td><WarrantTag status={w.status} /></td>
                        <td className="right small muted nowrap" title={dateTime(w.filedAt)}>{ago(w.filedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="toolbar"><Seg options={AREAS} value={area} onChange={setArea} label="Area" /></div>
            <ErrorNote error={log.error} />
            {log.isLoading ? <Loading /> : !entries.length ? <Empty icon="list" title="Nothing recorded here yet" /> : (
              <div className="rows">
                {entries.map(({ e, d }) => {
                  const [icon, tone] = AREA_ICON[d.area];
                  const toWarrant = (e.fields.id !== undefined && String(e.name).startsWith('warrant')) || e.name === 'disclosure_attested' || e.name === 'subject_revealed';
                  return (
                    <div key={e.id} className="r">
                      <span className={`ic-tile sm ${tone}`}><Icon name={icon} size={15} /></span>
                      <span className="grow" style={{ minWidth: 0 }}>
                        <span className="t1">{toWarrant ? <Link to={`/public/warrants/${String(e.fields.id)}`}>{d.title}</Link> : d.title}</span>
                        {d.detail && <span className="t2">{d.detail}</span>}
                      </span>
                      <span className="right nowrap" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                        <span className="small muted" title={dateTime(e.at)}>{ago(e.at)}</span>
                        <span className="xs muted">Ledger {e.ledger.toLocaleString()} · <TxLink tx={e.tx} /></span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
