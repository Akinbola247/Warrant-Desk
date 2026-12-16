import { Link, useParams } from 'react-router-dom';
import { accountOf, errorLabel, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { dateTime, money } from '../../lib/format';
import { Addr, Icon, Note, PageHead, Tag, TxLink } from '../../ui/kit';
import { ChainPanel, ChainRow, RoleShell } from '../../ui/shell';

const PLAIN: Record<string, string> = {
  DenyListed: 'The payee is on the operator deny list. Nothing moved.',
  RecipientNotVerified: 'The payee has not passed KYC.',
  InsufficientBalance: 'Not enough confidential USDC. Wrap more first.',
  TierLimitExceeded: "Over the sender's monthly limit.",
};

export default function BusinessRun() {
  const { id } = useParams();
  const s = useStore();
  const run = s.payrollRuns.find((r) => r.id === id);
  if (!run)
    return (
      <RoleShell role="business">
        <PageHead title="Run not found" actions={<Link className="btn sec" to="/business">Back</Link>} />
      </RoleShell>
    );
  const ok = run.lines.filter((l) => l.status === 'settled');
  const failed = run.lines.length - ok.length;
  return (
    <RoleShell role="business">
      <PageHead
        crumb={
          <Link to="/business" className="crumb">
            <Icon name="back" size={14} /> Payroll
          </Link>
        }
        title={run.label}
        sub={`${dateTime(run.at)} · ${ok.length} of ${run.lines.length} paid · ${money(ok.reduce((a, l) => a + l.amount, 0))} sent`}
        actions={failed ? <Tag tone="bad">{failed} failed</Tag> : <Tag tone="ok" icon="check">All paid</Tag>}
      />
      <div className="split">
        <div className="card scroll-x">
          <table className="t">
            <thead>
              <tr>
                <th>Payee</th>
                <th>Country</th>
                <th className="right">Amount</th>
                <th>Result</th>
                <th>Transaction</th>
              </tr>
            </thead>
            <tbody>
              {run.lines.map((l, i) => {
                const a = accountOf(s, l.to);
                return (
                  <tr key={i}>
                    <th>
                      <Addr id={l.to} name={a?.name} copy={false} />
                    </th>
                    <td>{a ? countryName(a.country) : '—'}</td>
                    <td className="right num">{money(l.amount)}</td>
                    <td>
                      {l.status === 'settled' ? (
                        <Tag tone="ok" icon="check">
                          Settled
                        </Tag>
                      ) : (
                        <div className="stack-s" style={{ gap: 2 }}>
                          <span className="err-code" style={{ color: '#991b1b' }}>
                            {errorLabel(l.error ?? '')}
                          </span>
                          <span className="xs muted">{PLAIN[l.error ?? ''] ?? ''}</span>
                        </div>
                      )}
                    </td>
                    <td>
                      <TxLink tx={l.tx} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <aside className="stack">
          <ChainPanel title="The same run, as the public sees it">
            {run.lines.map((l, i) => (
              <ChainRow key={i} k={`→ ${l.to.slice(0, 4)}…${l.to.slice(-4)}`} v={l.status === 'settled' ? 'amount encrypted' : 'failed'} />
            ))}
          </ChainPanel>
          {failed > 0 && (
            <Note tone="warn" title="Failed lines cost nothing">
              The contract checked the deny list and allow list before moving funds. Fix the payee or remove the line, then run it again.
            </Note>
          )}
        </aside>
      </div>
    </RoleShell>
  );
}
