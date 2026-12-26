import { useRequesters, useWarrants } from '../../lib/queries';
import { date } from '../../lib/format';
import { shownOrgName } from '../../lib/names';
import { AccountLink, Await, Country, Empty, Head, Note, Table, Tag } from '../../ui/kit';
import { KIND_LABEL } from '../../ui/warrant';

export default function Authorities() {
  const requesters = useRequesters();
  const warrants = useWarrants().data?.warrants;
  return (
    <>
      <Head title="Who is allowed to ask" sub="Custodians vote on every authority before it can file a warrant. Each can ask about accounts verified in its own country, or about accounts that are not verified." />
      <Note tone="info" title="These are test organizations">This deployment runs on Stellar testnet. The names below are the names recorded for this test, not real tax offices, regulators or courts.</Note>
      <Await q={requesters} what="The authorities could not be loaded">
        {({ requesters: list }) => (!list.length ? <Empty icon="scale" title="No authority has been approved yet">Until one is, nobody can file a warrant.</Empty> : (
          <Table
            cols={['Authority', 'Kind', 'Country', 'Status', 'n:Filed', 'n:Opened']}
            rows={list.map((r) => {
              const mine = warrants?.filter((w) => w.requester === r.account);
              return { key: r.account, cells: [
                <><b>{shownOrgName(r.name)}</b><span className="under"><AccountLink id={r.account} /></span></>, KIND_LABEL[r.kind], <Country code={r.country} />,
                r.status === 'active' ? <><Tag tone="ok">Approved</Tag><span className="under">Since {date(r.accreditedAt)}</span></> : <><Tag tone="bad">Suspended</Tag>{r.suspension && <span className="under">{r.suspension}</span>}</>,
                mine?.length ?? '…', mine?.filter((w) => w.status === 'disclosed').length ?? '…',
              ] };
            })}
          />
        ))}
      </Await>
    </>
  );
}
