import { Link } from 'react-router-dom';
import { accountOf, requesterOf, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, daysBetween, range, short } from '../../lib/format';
import { Note, PageHead, VoteDots, WarrantTag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function OperatorWarrants() {
  const s = useStore();
  const ws = [...s.warrants].sort((a, b) => b.id - a.id);
  return (
    <RoleShell role="operator">
      <PageHead title="Warrants" sub="Everything filed against Harbor accounts. Harbor sees what the public sees, plus the account holder's identity for support." />
      <div className="stack-l">
        <Note tone="info" title="Harbor can't approve a warrant on its own">
          Harbor's compliance team holds share #1, the same as any custodian. Disclosure needs a second, independent custodian.
        </Note>
        <section className="card scroll-x">
          <table className="t">
            <thead>
              <tr>
                <th>#</th>
                <th>Authority</th>
                <th>Holder</th>
                <th>Range</th>
                <th>Votes</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {ws.map((w) => {
                const a = accountOf(s, w.subject);
                return (
                  <tr key={w.id}>
                    <th>
                      <Link to={`/log/warrants/${w.id}`}>#{w.id}</Link>
                    </th>
                    <td>{requesterOf(s, w.requesterId)?.name}</td>
                    <td>
                      {a?.name} <span className="mono muted">{short(w.subject)}</span>
                      <div className="xs muted">{countryName(a?.country ?? 'ZZ')}</div>
                    </td>
                    <td>
                      {range(w.from, w.to)}
                      <div className="xs muted">
                        {daysBetween(w.from, w.to)} days · filed {date(w.filedAt)}
                      </div>
                    </td>
                    <td>
                      <VoteDots yes={w.approvals.length} no={w.rejections.length} />
                    </td>
                    <td>
                      <WarrantTag w={w} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </div>
    </RoleShell>
  );
}
