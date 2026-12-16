import { useDenyList } from '../../lib/queries';
import { ago, dateTime } from '../../lib/format';
import { AccountLink, Empty, ErrorNote, Loading, PageHead, TxLink } from '../../ui/kit';

/** Current deny-list entries. Removals stay on the transparency log, not here. */
export default function DenyList() {
  const deny = useDenyList();
  return (
    <div className="stack-l">
      <PageHead
        title="Deny list"
        sub="Accounts the operator has frozen. A listed account cannot send, receive, or withdraw confidential USDC. The entry and the reason are public, and they take effect at once."
      />
      {deny.isLoading ? <Loading /> : deny.isError ? <ErrorNote error={deny.error} /> : (
        <section className="card">
          <div className="toolbar"><span className="grow small muted">{deny.data?.accounts.length ?? 0} {deny.data?.accounts.length === 1 ? 'account' : 'accounts'}</span></div>
          {!deny.data?.accounts.length ? (
            <Empty icon="checkCircle" title="No account is on the deny list">A denied account cannot send, receive or withdraw confidential USDC until it is removed.</Empty>
          ) : (
            <div className="scroll-x">
              <table className="t">
                <thead><tr><th>Account</th><th>Reason</th><th>Transaction</th><th className="right">Since</th></tr></thead>
                <tbody>
                  {deny.data.accounts.map((d) => (
                    <tr key={d.account}>
                      <th><AccountLink id={d.account} /></th>
                      <td>{d.reason}</td>
                      <td><TxLink tx={d.tx} /></td>
                      <td className="right small muted nowrap" title={dateTime(d.at)}>{ago(d.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
