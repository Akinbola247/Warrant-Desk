import { Link } from 'react-router-dom';
import { publicLog, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { dateTime } from '../../lib/format';
import { Icon, Note, PageHead, Tag, TxLink } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function OperatorHealth() {
  const s = useStore();
  const verified = s.accounts.filter((a) => a.review === 'approved');
  const pendingReviews = s.reviews.filter((r) => r.status === 'pending_review').length;
  const countries = new Set(verified.map((a) => a.country));
  const openW = s.warrants.filter((w) => w.status === 'pending').length;
  const online = s.custodians.filter((c) => c.status === 'active' && c.nodeOnline).length;
  const failed24 = s.transfers.filter((t) => t.status === 'failed').length;
  const recent = publicLog(s).slice(0, 6);

  return (
    <RoleShell role="operator">
      <PageHead
        title="Harbor · operator console"
        sub="Harbor runs onboarding, sets country rules and keeps the service up. It cannot read balances or approve a warrant on its own."
      />
      <div className="stack-l">
        <div className="grid4">
          <div className="card card-p stat">
            <div className="v">{verified.length}</div>
            <div className="k">verified accounts · {countries.size} countries</div>
          </div>
          <Link to="/operator/onboarding" className="card card-p stat" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="v">{pendingReviews}</div>
            <div className="k">KYC / KYB cases need a human</div>
          </Link>
          <Link to="/operator/warrants" className="card card-p stat" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="v">{openW}</div>
            <div className="k">warrants waiting for custodians</div>
          </Link>
          <div className="card card-p stat">
            <div className="v" style={{ color: online < 2 ? '#991b1b' : undefined }}>{online} / 3</div>
            <div className="k">custodian nodes online · 2 needed</div>
          </div>
        </div>

        {online < 2 && (
          <Note tone="bad" title="Disclosure is blocked">
            Fewer than 2 custodian nodes are online. Approved warrants can't release records until one comes back.
          </Note>
        )}

        <div className="grid2">
          <section className="card">
            <div className="card-h">
              <h3>Custodian nodes</h3>
            </div>
            <table className="t">
              <tbody>
                {s.custodians.map((c) => (
                  <tr key={c.id}>
                    <th>
                      {c.name}
                      <div className="xs muted">
                        {c.description} · {countryName(c.country)}
                      </div>
                    </th>
                    <td>{c.status === 'active' ? `Share #${c.share}` : 'Candidate'}</td>
                    <td>{c.nodeOnline ? <Tag tone="ok">Online</Tag> : <Tag tone="bad">Offline</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="card">
            <div className="card-h">
              <h3>Infrastructure</h3>
            </div>
            <table className="t">
              <tbody>
                <tr>
                  <th>Stellar RPC</th>
                  <td>Testnet · events kept ~7 days</td>
                  <td><Tag tone="ok">Healthy</Tag></td>
                </tr>
                <tr>
                  <th>Event archive</th>
                  <td>{s.transfers.length + s.log.length} events since launch · 0 ledgers behind</td>
                  <td><Tag tone="ok">In sync</Tag></td>
                </tr>
                <tr>
                  <th>Fee sponsor</th>
                  <td>Pays network fees so users need no XLM</td>
                  <td><Tag tone="ok">Funded</Tag></td>
                </tr>
                <tr>
                  <th>Failed transfers</th>
                  <td>Deny list, limits, unverified payees</td>
                  <td><Tag tone={failed24 ? 'warn' : 'ok'}>{failed24}</Tag></td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>

        <section className="card">
          <div className="card-h">
            <h3>Latest on the public log</h3>
            <Link to="/log" className="small">
              Open log <Icon name="arrow" size={14} />
            </Link>
          </div>
          <table className="t">
            <tbody>
              {recent.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{dateTime(e.at)}</td>
                  <th>{e.title}</th>
                  <td>{e.actor}</td>
                  <td><TxLink tx={e.tx} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </RoleShell>
  );
}
