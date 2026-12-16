import { useState } from 'react';
import { ago, dateTime } from '../../lib/format';
import { Empty, ErrorNote, Loading, PageHead, SearchInput } from '../../ui/kit';
import { useOpAudit } from './api';

export default function Audit() {
  const audit = useOpAudit();
  const [q, setQ] = useState('');
  if (audit.isLoading) return <Loading />;
  const all = audit.data?.entries ?? [];
  const needle = q.trim().toLowerCase();
  const list = needle ? all.filter((e) => [e.action, e.target, e.actor_email, JSON.stringify(e.detail)].some((x) => x?.toLowerCase().includes(needle))) : all;
  return (
    <div className="stack-l">
      <PageHead title="Staff audit trail" sub="Every action taken through the operator’s systems, and by whom. On-chain actions also appear on the public log." />
      <ErrorNote error={audit.error} />
      <section className="card">
        <div className="toolbar">
          <span className="grow small muted">{needle ? `${list.length} of ${all.length} entries` : `${all.length} entries`}</span>
          <SearchInput value={q} onChange={setQ} placeholder="Search action, person or target" />
        </div>
        {!list.length ? <Empty icon="list" title={all.length ? 'Nothing matches' : 'Nothing recorded yet'} /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
              <tbody>
                {list.map((e) => (
                  <tr key={e.id}>
                    <td className="small nowrap" title={dateTime(e.at)}>{ago(e.at)}</td>
                    <td className="small">{e.actor_email ?? <span className="muted">System</span>}</td>
                    <td><span className="tag mut mono">{e.action}</span></td>
                    <td className="mono xs break">{e.target ?? '—'}</td>
                    <td><details><summary className="small">View</summary><pre className="json">{JSON.stringify(e.detail, null, 2)}</pre></details></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
