import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { accountOf, custodianOf, recordsFor, requestRecords, requesterOf, useStore, warrantExpired, warrantOf } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, dateTime, daysBetween, money, range } from '../../lib/format';
import { download, toCsv, totals } from '../../lib/statement';
import type { StatementRecord } from '../../lib/types';
import { Addr, ErrorNote, Hash, Icon, KV, Note, PageHead, Tag, TxLink, VoteDots, WarrantTag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function AuthorityWarrant() {
  const { id } = useParams();
  const s = useStore();
  const w = warrantOf(s, Number(id));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [fetched, setFetched] = useState<StatementRecord[] | null>(null);
  const [err, setErr] = useState<unknown>(null);

  if (!w || w.requesterId !== s.session.requesterId)
    return (
      <RoleShell role="authority">
        <PageHead title="Warrant not found" sub="It may belong to another authority. Switch “Signed in as” above." actions={<Link className="btn sec" to="/authority">Back</Link>} />
      </RoleShell>
    );

  const r = requesterOf(s, w.requesterId)!;
  const subj = accountOf(s, w.subject);
  const delivered = w.disclosure ? recordsFor(s, w.subject, w.from, w.to) : [];
  const tot = totals(delivered);

  // Default "other dates" form to the month after the warrant: the demo's out-of-scope ask.
  const nextFrom = from || new Date(Date.parse(w.to) + 86_400_000).toISOString().slice(0, 10);
  const nextTo = to || new Date(Date.parse(w.to) + 30 * 86_400_000).toISOString().slice(0, 10);

  return (
    <RoleShell role="authority">
      <PageHead
        crumb={
          <Link to="/authority" className="crumb">
            <Icon name="back" size={14} /> Warrants
          </Link>
        }
        title={`Warrant #${w.id}`}
        sub={`${w.basis} · ref ${w.reference} · filed ${dateTime(w.filedAt)}`}
        actions={<WarrantTag w={w} />}
      />
      <div className="split">
        <div className="stack-l">
          {w.status === 'pending' && (
            <Note tone="warn" icon="clock" title={`Waiting for custodians · ${w.approvals.length} of 2 approvals`}>
              Nothing is decrypted until a second custodian approves. Open the Custodian role to vote.
            </Note>
          )}
          {w.status === 'rejected' && (
            <Note tone="bad" title="Rejected by 2 of 3 custodians">
              {w.rejections.map((x) => `${custodianOf(s, x.custodianId)?.name}: “${x.note ?? ''}”`).join(' · ')}
            </Note>
          )}

          {w.disclosure && (
            <section className="card">
              <div className="card-h">
                <div>
                  <h3>Statement</h3>
                  <span className="xs muted">
                    Delivered {dateTime(w.disclosure.at)} by the custodian nodes · {delivered.length} records
                  </span>
                </div>
                <button
                  className="btn sec sm"
                  onClick={() =>
                    download(
                      `warrant-${w.id}-statement.csv`,
                      toCsv(delivered, [`Warrant #${w.id} · ${r.name}`, `Account ${w.subject}`, `Period ${w.from} to ${w.to}`, `SHA-256 ${w.disclosure!.statementHash}`]),
                    )
                  }
                >
                  <Icon name="download" size={15} /> CSV
                </button>
              </div>
              <div className="scroll-x">
                <table className="t">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Direction</th>
                      <th>Counterparty</th>
                      <th>Note</th>
                      <th className="right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {delivered.map((x) => (
                      <tr key={x.tx}>
                        <td className="nowrap">{date(x.at)}</td>
                        <td>{x.direction === 'in' ? 'Received' : 'Sent'}</td>
                        <td>
                          <Addr id={x.counterparty} />
                        </td>
                        <td>{x.memo}</td>
                        <td className="right num">
                          {x.direction === 'in' ? '+' : '−'}
                          {money(x.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4}>
                        In {money(tot.in)} · Out {money(tot.out)}
                      </td>
                      <td className="right num">{money(tot.net)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="card-f stack-s">
                <Hash label="Statement SHA-256 (also on the public log)" value={w.disclosure.statementHash} />
                <span className="xs muted">
                  Counterparties appear as addresses only. Their identities are not part of this warrant; that would need a warrant on their account.
                </span>
              </div>
            </section>
          )}

          {w.disclosure && (
            <section className="card">
              <div className="card-h">
                <h3>Ask the nodes for records</h3>
                <span className="xs muted">Each node checks the warrant before decrypting</span>
              </div>
              <div className="card-b stack">
                <div className="row">
                  <label className="field">
                    <span className="lbl">From</span>
                    <input className="in" type="date" value={nextFrom} onChange={(e) => setFrom(e.target.value)} />
                  </label>
                  <label className="field">
                    <span className="lbl">To</span>
                    <input className="in" type="date" value={nextTo} onChange={(e) => setTo(e.target.value)} />
                  </label>
                  <button
                    className="btn sec"
                    style={{ alignSelf: 'flex-end' }}
                    onClick={() => {
                      setErr(null);
                      setFetched(null);
                      try {
                        setFetched(requestRecords(r.id, w.id, nextFrom, nextTo));
                      } catch (e) {
                        setErr(e);
                      }
                    }}
                  >
                    Request
                  </button>
                </div>
                <ErrorNote error={err} />
                {fetched && (
                  <Note tone="ok" title={`${fetched.length} records returned`}>
                    Within warrant #{w.id}'s range, so all nodes answered.
                  </Note>
                )}
                {warrantExpired(w) && <span className="xs muted">This warrant's access period ended {date(w.expiresAt!)}. In-range requests now return WarrantExpired.</span>}
              </div>
            </section>
          )}
        </div>

        <aside className="stack">
          <div className="card card-p stack">
            <KV
              rows={[
                ['Account', <Addr id={w.subject} />],
                ['Resident in', countryName(subj?.country ?? 'ZZ')],
                ['Date range', `${range(w.from, w.to)} (${daysBetween(w.from, w.to)} days)`],
                ['Embargo', w.embargoUntil ? `Holder told on ${date(w.embargoUntil)}` : 'None: holder told at once'],
                ['Access until', w.expiresAt ? date(w.expiresAt) : 'Starts on approval'],
                ['Filed in', <TxLink tx={w.filedTx} />],
              ]}
            />
            <Hash label="Legal-basis document hash" value={w.docHash} />
          </div>
          <div className="card card-p stack-s">
            <div className="between">
              <span className="lbl">Custodian votes</span>
              <VoteDots yes={w.approvals.length} no={w.rejections.length} />
            </div>
            {s.custodians
              .filter((c) => c.status === 'active')
              .map((c) => {
                const a = w.approvals.find((x) => x.custodianId === c.id);
                const n = w.rejections.find((x) => x.custodianId === c.id);
                return (
                  <div key={c.id} className="list-item small">
                    <span>
                      <strong>{c.name}</strong>
                      <br />
                      <span className="xs muted">{a?.note ?? n?.note ?? (a || n ? '' : 'Not voted')}</span>
                    </span>
                    {a ? <Tag tone="ok">Approved</Tag> : n ? <Tag tone="bad">Rejected</Tag> : <Tag>Waiting</Tag>}
                  </div>
                );
              })}
          </div>
          <Link to={`/log/warrants/${w.id}`} className="btn sec">
            Public record of this warrant
          </Link>
        </aside>
      </div>
    </RoleShell>
  );
}
