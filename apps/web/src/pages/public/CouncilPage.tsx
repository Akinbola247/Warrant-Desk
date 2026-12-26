import { useCouncil, useProposals } from '../../lib/queries';
import { proposalMeaning, proposalStage, proposalTitle } from '../../lib/describe';
import { shownOrgName, useNames } from '../../lib/names';
import { AccountLink, Await, Empty, Head, KV, Note, Row, Rows, Sec, Table, Tag, Term } from '../../ui/kit';

export default function CouncilPage() {
  const council = useCouncil();
  const proposals = useProposals();
  const names = useNames();
  return (
    <>
      <Head title="Who holds the key" sub={<>Three <Term k="custodian">custodians</Term> each hold one part. Any two can approve a warrant. One alone can open nothing.</>} />
      <Await q={council} what="The custodians could not be loaded">
        {(c) => {
          const left = c.seats.filter((s) => !s.custodian).length;
          return (
            <>
              {c.phase === 'forming' && <Note tone="info" title={left ? `${['No', 'One', 'Two', 'Three'][left]} seat${left === 1 ? ' is' : 's are'} still empty` : 'The custodians are making the key'}>Warrants cannot be decided until all three custodians are in place and have made the key together.</Note>}
              {c.phase === 'resharing' && <Note tone="info" title="The key is being split again">Warrants can still be filed. Records can be opened again when every custodian has its new share.</Note>}
              <Note tone="info" title="Who runs the nodes on the live site">The team runs all three custodian nodes. The names are the names recorded for this test, not separate outside organizations. The independence column is the flag recorded when each seat was filled. That flag cannot be changed later. A later council can replace a seat with an organization that is independent of the operator.</Note>
              <Table
                cols={['Seat', 'Custodian', 'Independence', 'Status']}
                rows={c.seats.map((s) => ({
                  key: s.seat,
                  cells: s.custodian
                    ? [s.seat, <b>{shownOrgName(s.custodian.name)}</b>, s.custodian.independent ? 'Independent' : 'Run by the operator', s.custodian.accepted ? (s.custodian.key_share ? <Tag tone="ok">Holds a key share</Tag> : <Tag tone="info">Waiting for its key share</Tag>) : <Tag tone="warn">Has not accepted yet</Tag>]
                    : [s.seat, 'Empty', '', ''],
                }))}
                foot="At least two of the three must be independent of the operator."
              />
              <Sec title="Proposed changes" sub="Changes to seats, rules and approved authorities need two of three votes.">
                <Await q={proposals} what="The proposals could not be loaded" lines={3}>
                  {({ proposals: list }) => (list.length ? (
                    <Rows>
                      {list.map((p) => {
                        const st = proposalStage(p);
                        const notes = p.votes.filter((v) => v.note);
                        return (
                          <Row key={p.id} icon="edit" title={`${proposalTitle(p.action, names)}`} right={<Tag tone={st.tone}>{st.label}</Tag>}>
                            Proposal #{p.id}. {proposalMeaning(p.action, c.seats).join(' ')}{st.when && ` ${st.when}.`}{notes.map((v) => ` Custodian ${v.seat}: “${v.note}”`)}
                          </Row>
                        );
                      })}
                    </Rows>
                  ) : <Empty icon="edit" title="Nothing has been proposed yet" />)}
                </Await>
              </Sec>
              <details className="more">
                <summary>Technical details</summary>
                <KV rows={[
                  ['Approvals needed', '2 of 3'],
                  [<Term k="version">Key version</Term>, c.epoch],
                  c.auditorKey ? [<><Term k="dkey">Disclosure key</Term> (public half)</>, <code>{c.auditorKey}</code>] : null,
                  ...c.seats.flatMap((s) => (s.custodian ? [[`${shownOrgName(s.custodian.name)}, account`, <AccountLink id={s.custodian.account} />] as [string, React.ReactNode], [`${shownOrgName(s.custodian.name)}, node`, <><AccountLink id={s.custodian.node} /> {s.nodeUrl && <a className="lnk" href={`${s.nodeUrl}/status`} target="_blank" rel="noreferrer">{new URL(s.nodeUrl).host}</a>}</>] as [string, React.ReactNode]] : [])),
                ]} />
              </details>
            </>
          );
        }}
      </Await>
    </>
  );
}
