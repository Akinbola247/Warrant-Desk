import { Link } from 'react-router-dom';
import { custodianOf, sortedLog, useStore } from '../../lib/backend';
import { dateTime } from '../../lib/format';
import { Empty, PageHead, Tag, TxLink } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function CustodianHistory() {
  const s = useStore();
  const me = custodianOf(s, s.session.custodianId);
  if (!me) return <RoleShell role="custodian">{null}</RoleShell>;
  const mine = sortedLog(
    s.log.filter((e) => e.actor === me.name && ['warrant_approved', 'warrant_rejected', 'requester_vote', 'custodian_candidate'].includes(e.kind)),
  );
  const approved = mine.filter((e) => e.kind === 'warrant_approved').length;
  const rejected = mine.filter((e) => e.kind === 'warrant_rejected').length;

  return (
    <RoleShell role="custodian">
      <PageHead title="My decisions" sub={`Everything ${me.name} has signed. The same list is public; this is how you are held to account.`} />
      <div className="grid3" style={{ marginBottom: 24 }}>
        <div className="card card-p stat">
          <div className="v">{approved}</div>
          <div className="k">warrants approved</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{rejected}</div>
          <div className="k">warrants rejected</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{mine.length - approved - rejected}</div>
          <div className="k">council votes</div>
        </div>
      </div>
      <section className="card scroll-x">
        <table className="t">
          <thead>
            <tr>
              <th>When</th>
              <th>Decision</th>
              <th>Note</th>
              <th>Transaction</th>
            </tr>
          </thead>
          <tbody>
            {mine.length === 0 && (
              <tr>
                <td colSpan={4}>
                  <Empty>No decisions yet.</Empty>
                </td>
              </tr>
            )}
            {mine.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{dateTime(e.at)}</td>
                <th>
                  {e.warrantId != null ? <Link to={`/custodian/warrants/${e.warrantId}`}>{e.title}</Link> : e.title}{' '}
                  {e.kind === 'warrant_rejected' && <Tag tone="bad">Reject</Tag>}
                </th>
                <td>{e.detail}</td>
                <td>
                  <TxLink tx={e.tx} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </RoleShell>
  );
}
