import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useRefusals } from '../../lib/queries';
import { ago, dateTime } from '../../lib/format';
import { Empty, Loading, PageHead, Seg, Tag, TxLink } from '../../ui/kit';

export default function Refusals() {
  const refusals = useRefusals();
  const [by, setBy] = useState<'all' | 'registry' | 'node'>('all');
  if (refusals.isLoading) return <Loading />;
  const all = refusals.data?.refusals ?? [];
  const list = all.filter((r) => by === 'all' || (by === 'node') === r.byNode);
  return (
    <div className="stack-l">
      <PageHead title="Refusals" sub="Every filing the registry turned away and every disclosure a custodian node declined, with the reason. A refusal is recorded, never silent." />
      <div className="stats">
        <div className="stat"><span className="k">Refused by the registry</span><span className="v">{all.filter((r) => !r.byNode).length}</span><span className="h">Filings outside the rules: wrong jurisdiction, period too long, not accredited</span></div>
        <div className="stat"><span className="k">Declined by a custodian node</span><span className="v">{all.filter((r) => r.byNode).length}</span><span className="h">Disclosure requests a node would not answer</span></div>
      </div>
      <section className="card">
        <div className="toolbar"><Seg options={[['all', 'All'], ['registry', 'Registry'], ['node', 'Custodian nodes']]} value={by} onChange={setBy} label="Refused by" /></div>
        {!list.length ? <Empty icon="checkCircle" title="Nothing has been refused" /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Authority</th><th>Refused by</th><th>Reason</th><th>Transaction</th><th className="right">When</th></tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={`${r.byNode}-${r.id}`}>
                    <th>{r.requesterName ?? <span className="mono">{r.requester.slice(0, 6)}…</span>}</th>
                    <td>{r.byNode ? <Tag tone="dark">Custodian seat {r.seat}</Tag> : <Tag>Registry</Tag>}{r.warrant !== undefined && <span className="sub"><Link to={`/public/warrants/${r.warrant}`}>Warrant #{r.warrant}</Link></span>}</td>
                    <td>{r.reason}{r.note && <span className="sub">{r.note}</span>}</td>
                    <td><TxLink tx={r.tx} /></td>
                    <td className="right small muted nowrap" title={dateTime(r.at)}>{ago(r.at)}</td>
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
