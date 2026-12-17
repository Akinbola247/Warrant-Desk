import { useDenyList } from '../../lib/queries';
import { date } from '../../lib/format';
import { AccountLink, Await, Empty, Head, Lnk, Table, TxLink } from '../../ui/kit';

/** Accounts blocked now. Blocks that were lifted stay in the list of events. */
export default function DenyList() {
  const deny = useDenyList();
  return (
    <>
      <Head title="Blocked accounts" sub="A blocked account cannot send, receive or withdraw. Warrant Desk adds and removes blocks, and every change is public." />
      <Await q={deny} what="The blocked accounts could not be loaded">
        {({ accounts }) => (!accounts.length ? <Empty icon="checkc" title="No account is blocked">If one is, its address and the reason will appear here.</Empty> : (
          <Table cols={['Account', 'Reason', 'Since', 'Proof']} rows={accounts.map((d) => ({ key: d.account, cells: [<AccountLink id={d.account} />, d.reason, date(d.at), <TxLink tx={d.tx} />] }))} foot={<>Blocks that were lifted are kept in <Lnk to="/public/log?tab=events">all events</Lnk>.</>} />
        ))}
      </Await>
    </>
  );
}
