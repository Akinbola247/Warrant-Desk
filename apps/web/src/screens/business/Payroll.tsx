import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { accountOf, isDenied, runPayroll, useStore, wrap } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { dateTime, money, short } from '../../lib/format';
import { IDS } from '../../lib/seed';
import { ErrorNote, Icon, Note, PageHead, ReviewTag, Tag } from '../../ui/kit';
import { ChainPanel, ChainRow, RoleShell } from '../../ui/shell';

type Line = { to: string; amount: string };

const DEFAULT_LINES: Line[] = [
  { to: IDS.ada, amount: '3000' },
  { to: IDS.lucia, amount: '3100' },
  { to: IDS.minh, amount: '1800' },
  { to: IDS.jonas, amount: '2900' },
];

export default function BusinessPayroll() {
  const s = useStore();
  const nav = useNavigate();
  const me = accountOf(s, s.session.businessId);
  const [lines, setLines] = useState<Line[]>(DEFAULT_LINES);
  const [label, setLabel] = useState('Salaries · December 2026');
  const [wrapAmt, setWrapAmt] = useState('');
  const [err, setErr] = useState<unknown>(null);

  if (!me || me.kind !== 'business') {
    return (
      <RoleShell role="business">
        <PageHead title="No business account" sub="Open one with KYB first." actions={<Link className="btn pri" to="/business/onboard">Open a business account</Link>} />
      </RoleShell>
    );
  }

  const review = s.reviews.find((r) => r.accountId === me.id);
  const payees = s.accounts.filter((a) => a.id !== me.id && a.review === 'approved');
  const total = lines.reduce((a, l) => a + (Number(l.amount) || 0), 0);
  const runs = s.payrollRuns.filter((r) => r.businessId === me.id).sort((a, b) => b.at.localeCompare(a.at));
  const approved = me.review === 'approved';

  return (
    <RoleShell role="business">
      <PageHead
        title={me.name}
        sub={
          <>
            {countryName(me.country)} · <span className="mono">{short(me.id, 6, 6)}</span>
          </>
        }
        actions={<ReviewTag status={me.review} />}
      />

      {!approved && review && (
        <div className="card card-p stack" style={{ marginBottom: 24 }}>
          <h3>Waiting for KYB review</h3>
          <p className="muted">{review.note}</p>
          <div className="row-s">
            <Tag tone={review.checks.document === 'pass' ? 'ok' : 'bad'}>Registry {review.checks.document}</Tag>
            <Tag tone={review.checks.sanctions === 'clear' ? 'ok' : 'warn'}>Screening {review.checks.sanctions.replace('_', ' ')}</Tag>
            <Tag tone={review.checks.ubo === 'pass' ? 'ok' : 'warn'}>Owners {review.checks.ubo}</Tag>
          </div>
          <Link to="/operator/onboarding" className="small">
            Open as operator to decide this case
          </Link>
        </div>
      )}

      <div className="split">
        <div className="stack-l">
          <div className="grid2">
            <div className="card card-p stack-s">
              <span className="lbl">Public USDC</span>
              <div className="stat">
                <div className="v num">{money(me.publicBalance)}</div>
              </div>
              <span className="xs muted">Visible to anyone on Stellar</span>
              <div className="row" style={{ marginTop: 8 }}>
                <input
                  className="in num"
                  style={{ width: 140 }}
                  aria-label="Amount to wrap"
                  placeholder={String(me.publicBalance)}
                  value={wrapAmt}
                  onChange={(e) => setWrapAmt(e.target.value.replace(/[^0-9.]/g, ''))}
                />
                <button
                  className="btn sec"
                  disabled={!approved || me.publicBalance <= 0}
                  onClick={() => {
                    setErr(null);
                    try {
                      wrap(me.id, Number(wrapAmt) || me.publicBalance);
                      setWrapAmt('');
                    } catch (e) {
                      setErr(e);
                    }
                  }}
                >
                  Wrap into confidential
                </button>
              </div>
            </div>
            <div className="card card-p stack-s">
              <span className="lbl">Confidential USDC</span>
              <div className="stat">
                <div className="v num">{money(me.balance)}</div>
              </div>
              <span className="xs muted">
                <Icon name="lock" size={12} /> Only {me.name} can read this
              </span>
            </div>
          </div>

          <section className="card">
            <div className="card-h">
              <div className="row">
                <h3>New payment run</h3>
                <input className="in" style={{ width: 260, minHeight: 36 }} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Run name" />
              </div>
              <span className="small muted">Each line is one confidential transfer</span>
            </div>
            <div className="scroll-x">
              <table className="t">
                <thead>
                  <tr>
                    <th>Pay to</th>
                    <th>Country</th>
                    <th>Status</th>
                    <th className="right">Amount (USDC)</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const a = accountOf(s, l.to);
                    return (
                      <tr key={i}>
                        <td>
                          <select
                            className="in"
                            value={l.to}
                            aria-label={`Payee ${i + 1}`}
                            onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))}
                          >
                            {[...payees, ...s.accounts.filter((x) => isDenied(s, x.id))].map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} · {short(p.id)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="nowrap">{a ? countryName(a.country) : '—'}</td>
                        <td>{a && isDenied(s, a.id) ? <Tag tone="bad">Deny list</Tag> : <Tag tone="ok">Verified</Tag>}</td>
                        <td className="right">
                          <input
                            className="in num right"
                            style={{ width: 120 }}
                            aria-label={`Amount ${i + 1}`}
                            value={l.amount}
                            onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^0-9.]/g, '') } : x)))}
                          />
                        </td>
                        <td>
                          <button className="btn sec sm" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                            <Icon name="x" size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>
                      <button className="btn ghost sm" onClick={() => setLines([...lines, { to: payees[0]?.id ?? '', amount: '' }])}>
                        + Add line
                      </button>
                    </td>
                    <td className="right num">{money(total)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="card-f between">
              <span className="small muted">
                {total > me.balance ? `Wrap at least ${money(total - me.balance)} more first.` : 'Fees are sponsored by Harbor.'}
              </span>
              <button
                className="btn pri"
                disabled={!approved || lines.length === 0 || total <= 0}
                onClick={() => {
                  const run = runPayroll(
                    me.id,
                    label,
                    lines.filter((l) => Number(l.amount) > 0).map((l) => ({ to: l.to, amount: Number(l.amount) })),
                  );
                  nav(`/business/runs/${run.id}`);
                }}
              >
                <Icon name="send" /> Pay {lines.length} people
              </button>
            </div>
          </section>
          <ErrorNote error={err} />

          <section className="card">
            <div className="card-h">
              <h3>Past runs</h3>
            </div>
            {runs.length === 0 ? (
              <p className="muted small card-b">No runs yet from this app.</p>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>When</th>
                    <th>Result</th>
                    <th className="right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => {
                    const ok = r.lines.filter((l) => l.status === 'settled');
                    return (
                      <tr key={r.id} className="click" onClick={() => nav(`/business/runs/${r.id}`)}>
                        <th>
                          <Link to={`/business/runs/${r.id}`}>{r.label}</Link>
                        </th>
                        <td>{dateTime(r.at)}</td>
                        <td>
                          {ok.length} of {r.lines.length} paid {ok.length < r.lines.length && <Tag tone="bad">{r.lines.length - ok.length} failed</Tag>}
                        </td>
                        <td className="right num">{money(ok.reduce((a, l) => a + l.amount, 0))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <aside className="stack">
          <ChainPanel title="What a competitor watching you sees">
            <ChainRow k="Wraps" v="amount visible" />
            <ChainRow k="Payroll transfers" v={`${lines.length} addresses`} />
            <ChainRow k="Each salary" v="encrypted" />
            <ChainRow k="Total paid" v="encrypted" />
            <hr />
            <div className="row-k">
              On a normal stablecoin every salary is public forever. Here only the payer, the payee and a warrant approved by 2 of 3 custodians can
              read an amount.
            </div>
          </ChainPanel>
          <Note tone="info" title="Try a blocked line">
            Add a line to <strong>Bluewater Trading</strong> (on the deny list). The run continues; that line fails on-chain with DenyListed.
          </Note>
        </aside>
      </div>
    </RoleShell>
  );
}
