import { useParams } from 'react-router-dom';
import { useCouncil, useWarrants } from '../../lib/queries';
import { Await, Btn, Empty, Head, Note, Sec, WarrantTag } from '../../ui/kit';
import { Decisions, OnRecord, WarrantPaper, WarrantTrack } from '../../ui/warrant';

export default function WarrantPage() {
  const { id } = useParams();
  const warrants = useWarrants();
  const council = useCouncil().data;
  return (
    <Await q={warrants} what="This warrant could not be loaded" lines={7}>
      {(d) => {
        const w = d.warrants.find((x) => x.id === Number(id));
        if (!w) return <Empty icon="doc" title="There is no warrant with that number" action={<Btn to="/public/log">All warrants</Btn>}>Check the number, or look through the full list.</Empty>;
        return (
          <>
            <Head back={['All warrants', '/public/log']} title={`Warrant #${w.id}`} actions={<WarrantTag status={w.status} />} />
            {w.violation && <Note tone="bad" title="Filed outside the authority’s country">The account was verified in another country. This is marked on the public record.</Note>}
            <WarrantTrack w={w} />
            <div className="split">
              <WarrantPaper w={w} />
              <div>
                <Sec title="What each custodian decided" sub="Two approvals open the records. Two refusals end the request."><Decisions w={w} council={council} /></Sec>
              </div>
            </div>
            <OnRecord w={w} council={council} />
          </>
        );
      }}
    </Await>
  );
}
