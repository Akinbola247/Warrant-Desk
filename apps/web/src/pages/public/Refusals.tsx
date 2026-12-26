import { useRefusals } from '../../lib/queries';
import { REFUSAL_REASONS } from '../../lib/describe';
import { date } from '../../lib/format';
import { shownOrgName } from '../../lib/names';
import { Addr, Await, Empty, Head, Lnk, Table, TxLink } from '../../ui/kit';

export default function Refusals() {
  const refusals = useRefusals();
  return (
    <>
      <Head title="Requests that were turned away" sub="The network blocks requests that break the rules before a custodian ever sees them. Votes by custodians are on each warrant’s own page." />
      <Await q={refusals} what="The refusals could not be loaded">
        {({ refusals: list }) => (!list.length ? <Empty icon="checkc" title="Nothing has been turned away">If a request breaks the rules it will be listed here with the reason.</Empty> : (
          <Table
            cols={['Authority', 'Stopped by', 'Reason', 'Date', 'Proof']}
            rows={list.map((r) => ({ key: `${r.byNode}-${r.id}`, cells: [
              <b>{r.requesterName ? shownOrgName(r.requesterName) : <Addr id={r.requester} />}</b>,
              r.byNode ? <>Custodian {r.seat}’s node, when records were requested{r.warrant !== undefined && <> for <Lnk to={`/public/warrants/${r.warrant}`}>warrant #{r.warrant}</Lnk></>}</> : 'The network, before any custodian saw it',
              <>{r.byNode ? r.reason : REFUSAL_REASONS[r.code] ?? r.reason}{r.note && <span className="under">{r.note}</span>}</>, date(r.at), <TxLink tx={r.tx} />,
            ] }))}
          />
        ))}
      </Await>
    </>
  );
}
