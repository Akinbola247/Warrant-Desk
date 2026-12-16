import { Link, useNavigate } from 'react-router-dom';
import { accountOf, requesterOf, scopeSummary, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, daysBetween, range, short } from '../../lib/format';
import { Empty, Icon, PageHead, Tag, WarrantTag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';
import { Progress } from './Apply';

export default function AuthorityWarrants() {
  const s = useStore();
  const nav = useNavigate();
  const r = requesterOf(s, s.session.requesterId);
  if (!r)
    return (
      <RoleShell role="authority">
        <PageHead title="No authority selected" actions={<Link className="btn pri" to="/authority/apply">Apply</Link>} />
      </RoleShell>
    );
  const mine = s.warrants.filter((w) => w.requesterId === r.id).sort((a, b) => b.id - a.id);
  const refusals = s.log.filter((e) => e.requesterId === r.id && e.kind === 'contract_rejected');

  return (
    <RoleShell role="authority">
      <PageHead
        title={r.name}
        sub={
          <>
            {countryName(r.country)} · {r.mandate}
          </>
        }
        actions={
          r.status === 'accredited' && (
            <Link className="btn pri" to="/authority/new">
              <Icon name="doc" /> File a warrant
            </Link>
          )
        }
      />
      {r.status !== 'accredited' ? (
        <div style={{ maxWidth: 720 }}>
          <Progress s={s} r={r} />
        </div>
      ) : (
        <div className="stack-l">
          <div className="note info">
            <Icon name="scale" />
            <div className="small">
              <strong>Your scope:</strong> {scopeSummary(s, r)}. Each warrant covers one account and one date range, and needs 2 of 3 custodians
              before anything is decrypted.
            </div>
          </div>
          <section className="card scroll-x">
            <table className="t">
              <thead>
                <tr>
                  <th>Warrant</th>
                  <th>Account</th>
                  <th>Date range</th>
                  <th>Filed</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {mine.length === 0 && (
                  <tr>
                    <td colSpan={5}>
                      <Empty>No warrants yet.</Empty>
                    </td>
                  </tr>
                )}
                {mine.map((w) => (
                  <tr key={w.id} className="click" onClick={() => nav(`/authority/warrants/${w.id}`)}>
                    <th>
                      <Link to={`/authority/warrants/${w.id}`}>#{w.id}</Link>
                      <div className="xs muted">{w.reference}</div>
                    </th>
                    <td>
                      <span className="mono">{short(w.subject)}</span>
                      <div className="xs muted">{countryName(accountOf(s, w.subject)?.country ?? 'ZZ')} resident</div>
                    </td>
                    <td>
                      {range(w.from, w.to)}
                      <div className="xs muted">{daysBetween(w.from, w.to)} days</div>
                    </td>
                    <td>{date(w.filedAt)}</td>
                    <td>
                      <WarrantTag w={w} />
                      {w.embargoUntil && <div className="xs muted">Notice delayed to {date(w.embargoUntil)}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {refusals.length > 0 && (
            <section className="card">
              <div className="card-h">
                <h3>Refused by the contract</h3>
                <Tag>Public</Tag>
              </div>
              <table className="t">
                <tbody>
                  {refusals.map((e) => (
                    <tr key={e.id}>
                      <th className="err-code">{e.title.replace('Rejected by contract: ', '')}</th>
                      <td>{e.detail}</td>
                      <td className="nowrap">{date(e.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      )}
    </RoleShell>
  );
}
