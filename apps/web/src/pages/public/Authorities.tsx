import { useState } from 'react';
import { useRequesters, useWarrants } from '../../lib/queries';
import { ago, dateTime } from '../../lib/format';
import { AccountLink, Country, Empty, Loading, PageHead, SearchInput, Tag } from '../../ui/kit';
import { KIND_LABEL } from '../../ui/warrant';

export default function Authorities() {
  const requesters = useRequesters();
  const warrants = useWarrants();
  const [q, setQ] = useState('');
  if (requesters.isLoading) return <Loading />;
  const all = requesters.data?.requesters ?? [];
  const needle = q.trim().toLowerCase();
  const list = needle ? all.filter((r) => r.name.toLowerCase().includes(needle) || r.country.toLowerCase().includes(needle)) : all;
  return (
    <div className="stack-l">
      <PageHead title="Accredited authorities" sub="Only authorities accredited by two of three custodians can file warrants, and only against accounts in their own jurisdiction." />
      <section className="card">
        <div className="toolbar">
          <span className="grow small muted">{all.filter((r) => r.status === 'active').length} active · {all.filter((r) => r.status === 'suspended').length} suspended</span>
          <SearchInput value={q} onChange={setQ} placeholder="Search authorities" />
        </div>
        {!list.length ? <Empty icon="landmark" title={all.length ? 'No authority matches' : 'No authority has been accredited yet'} /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Authority</th><th>Kind</th><th>Jurisdiction</th><th className="num">Filed</th><th className="num">Disclosed</th><th>Status</th><th className="right">Accredited</th></tr></thead>
              <tbody>
                {list.map((r) => {
                  const ws = warrants.data?.warrants.filter((w) => w.requester === r.account) ?? [];
                  return (
                    <tr key={r.account}>
                      <th>{r.name}<span className="sub"><AccountLink id={r.account} /></span></th>
                      <td>{KIND_LABEL[r.kind]}</td>
                      <td><Country code={r.country} /></td>
                      <td className="num">{ws.length}</td>
                      <td className="num">{ws.filter((w) => w.status === 'disclosed').length}</td>
                      <td>{r.status === 'active' ? <Tag tone="ok" icon="checkCircle">Active</Tag> : <Tag tone="bad" icon="ban">Suspended</Tag>}{r.suspension && <span className="sub">{r.suspension}</span>}</td>
                      <td className="right small muted nowrap" title={dateTime(r.accreditedAt)}>{ago(r.accreditedAt)}</td>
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
