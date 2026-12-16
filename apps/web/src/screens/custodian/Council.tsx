import { Link } from 'react-router-dom';
import { custodianOf, scopeSummary, useStore, voteCustodian, voteRequester, ROTATION_TIMELOCK_DAYS } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import { Empty, Icon, Note, PageHead, RequesterTag, Tag, VoteDots } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function CustodianCouncil() {
  const s = useStore();
  const me = custodianOf(s, s.session.custodianId);
  if (!me) return <RoleShell role="custodian">{null}</RoleShell>;
  const active = me.status === 'active';
  const proposed = s.requesters.filter((r) => r.status === 'proposed');
  const decided = s.requesters.filter((r) => r.status === 'accredited' || r.status === 'rejected');
  const candidates = s.custodians.filter((c) => c.status === 'candidate');

  return (
    <RoleShell role="custodian">
      <PageHead
        title="Council votes"
        sub="The same 3 custodians who approve warrants also decide who may file them, and who joins the council."
      />
      {!active && <Note tone="warn" title="Candidates can't vote">Your share hasn't been dealt yet.</Note>}
      <div className="stack-l">
        <section className="card">
          <div className="card-h">
            <h3>Authorities waiting for accreditation</h3>
            <span className="xs muted">Proposed by the operator after it checked their identity</span>
          </div>
          {proposed.length === 0 ? (
            <Empty>No authority is waiting. New applications are first checked under Operator → Authorities & custodians.</Empty>
          ) : (
            <div className="card-b stack">
              {proposed.map((r) => {
                const voted = r.approvals.includes(me.id) || r.rejections.includes(me.id);
                return (
                  <div key={r.id} className="card card-p stack-s">
                    <div className="between">
                      <div>
                        <strong>{r.name}</strong>
                        <div className="small muted">
                          {countryName(r.country)} · {r.mandate} · {r.contactEmail}
                        </div>
                      </div>
                      <VoteDots yes={r.approvals.length} no={r.rejections.length} />
                    </div>
                    <div className="small">
                      <span className="muted">Scope if accredited:</span> {scopeSummary(s, r)}
                    </div>
                    <div className="small">
                      <span className="muted">Officers:</span> {r.officers.map((o) => `${o.name} (${o.title})`).join(', ')}
                    </div>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {voted ? (
                        <Tag tone="ok">You voted {r.approvals.includes(me.id) ? 'yes' : 'no'}</Tag>
                      ) : (
                        <>
                          <button className="btn dng sm" disabled={!active} onClick={() => voteRequester(me.id, r.id, 'reject')}>
                            Vote no
                          </button>
                          <button className="btn pri sm" disabled={!active} onClick={() => voteRequester(me.id, r.id, 'approve')}>
                            <Icon name="check" size={15} /> Vote yes
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-h">
            <h3>Custodian changes</h3>
            <span className="xs muted">Nomination → candidate accepts → 2 of 3 approve → {ROTATION_TIMELOCK_DAYS}-day timelock → shares re-dealt</span>
          </div>
          {candidates.length === 0 ? (
            <Empty>No custodian change in progress.</Empty>
          ) : (
            <table className="t">
              <tbody>
                {candidates.map((c) => {
                  const mine = c.approvals?.includes(me.id);
                  return (
                    <tr key={c.id}>
                      <th>
                        {c.name}
                        <div className="xs muted">
                          {c.description} · {countryName(c.country)} · replaces {custodianOf(s, c.replaces ?? '')?.name}
                        </div>
                      </th>
                      <td>{c.accepted ? <Tag tone="ok">Accepted</Tag> : <Tag tone="warn">Not yet accepted</Tag>}</td>
                      <td>
                        <VoteDots yes={c.approvals?.length ?? 0} no={0} />
                      </td>
                      <td>{c.activatesAt ? `Active on ${date(c.activatesAt)}` : ''}</td>
                      <td className="right">
                        {mine ? (
                          <Tag tone="ok">You approved</Tag>
                        ) : (
                          <button className="btn pri sm" disabled={!active || !c.accepted || c.id === me.id} onClick={() => voteCustodian(me.id, c.id)}>
                            Approve
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <section className="card">
          <div className="card-h">
            <h3>Decided</h3>
          </div>
          <table className="t">
            <tbody>
              {decided.map((r) => (
                <tr key={r.id}>
                  <th>{r.name}</th>
                  <td>{scopeSummary(s, r)}</td>
                  <td>
                    <RequesterTag status={r.status} />
                  </td>
                  <td className="nowrap">{r.accreditedAt ? date(r.accreditedAt) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <p className="small muted">
          Public record of every vote: <Link to="/log">transparency log</Link>.
        </p>
      </div>
    </RoleShell>
  );
}
