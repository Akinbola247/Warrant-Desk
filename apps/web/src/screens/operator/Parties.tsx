import { useState } from 'react';
import { declineApplication, nominateCustodian, proposeRequester, scopeSummary, useStore, ROTATION_TIMELOCK_DAYS } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import { CountrySelect, Empty, Field, Note, PageHead, RequesterTag, Tag, VoteDots } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function OperatorParties() {
  const s = useStore();
  const applied = s.requesters.filter((r) => r.status === 'applied');
  const others = s.requesters.filter((r) => r.status !== 'applied');
  const active = s.custodians.filter((c) => c.status === 'active');
  const [nom, setNom] = useState({ name: '', description: '', country: '', independent: true, replaces: 'c3' });
  const independentAfter = active.filter((c) => c.id !== nom.replaces && c.independent).length + (nom.independent ? 1 : 0);

  return (
    <RoleShell role="operator">
      <PageHead
        title="Authorities & custodians"
        sub="Harbor brings parties in, but only proposes them. Custodians decide who is accredited and who joins the council."
      />
      <div className="stack-l">
        <section className="card">
          <div className="card-h">
            <h3>New authority applications · {applied.length}</h3>
            <span className="xs muted">Check identity, mandate and official domain, then propose to the council</span>
          </div>
          {applied.length === 0 ? (
            <Empty>No applications. Authorities apply from Authority → Apply for accreditation.</Empty>
          ) : (
            <table className="t">
              <tbody>
                {applied.map((r) => (
                  <tr key={r.id}>
                    <th>
                      {r.name}
                      <div className="xs muted">
                        {countryName(r.country)} · {r.mandate} · {r.contactEmail} · applied {date(r.appliedAt)}
                      </div>
                      <div className="xs muted">Officers: {r.officers.map((o) => `${o.name} (${o.title})`).join(', ')}</div>
                    </th>
                    <td className="small">{scopeSummary(s, r)}</td>
                    <td className="right nowrap">
                      <button className="btn dng sm" onClick={() => declineApplication(r.id)}>
                        Decline
                      </button>{' '}
                      <button className="btn pri sm" onClick={() => proposeRequester(r.id)}>
                        Verified · propose to council
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card scroll-x">
          <div className="card-h">
            <h3>Authorities</h3>
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>Authority</th>
                <th>Scope</th>
                <th>Votes</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {others.map((r) => (
                <tr key={r.id}>
                  <th>
                    {r.name}
                    <div className="xs muted">{r.contactEmail}</div>
                  </th>
                  <td className="small">{scopeSummary(s, r)}</td>
                  <td>
                    <VoteDots yes={r.approvals.length} no={r.rejections.length} />
                  </td>
                  <td>
                    <RequesterTag status={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <div className="split">
          <section className="card">
            <div className="card-h">
              <h3>Custodian council · 2 of 3</h3>
            </div>
            <table className="t">
              <thead>
                <tr>
                  <th>Custodian</th>
                  <th>Independent</th>
                  <th>Share</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {s.custodians.map((c) => (
                  <tr key={c.id}>
                    <th>
                      {c.name}
                      <div className="xs muted">
                        {c.description} · {countryName(c.country)}
                      </div>
                    </th>
                    <td>{c.independent ? <Tag tone="ok">Yes</Tag> : <Tag>Operator</Tag>}</td>
                    <td>#{c.share}</td>
                    <td>
                      {c.status === 'active' ? (
                        <Tag tone="ok">Active</Tag>
                      ) : (
                        <Tag tone="warn">
                          Candidate · {c.accepted ? 'accepted' : 'not accepted'} · {c.approvals?.length ?? 0}/2
                        </Tag>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="card-f small muted">
              Rule: at least 2 of 3 custodians must be independent of Harbor, so Harbor plus one ally is never enough by itself.
            </div>
          </section>

          <section className="card">
            <div className="card-h">
              <h3>Nominate a replacement</h3>
            </div>
            <form
              className="card-b stack"
              onSubmit={(e) => {
                e.preventDefault();
                nominateCustodian(nom);
                setNom({ ...nom, name: '', description: '' });
              }}
            >
              <Field label="Replaces" htmlFor="nr">
                <select id="nr" className="in" value={nom.replaces} onChange={(e) => setNom({ ...nom, replaces: e.target.value })}>
                  {active.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (share #{c.share})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Organisation" htmlFor="nn">
                <input id="nn" className="in" value={nom.name} onChange={(e) => setNom({ ...nom, name: e.target.value })} placeholder="e.g. Civil Liberties Trust" />
              </Field>
              <Field label="What it is" htmlFor="nd">
                <input id="nd" className="in" value={nom.description} onChange={(e) => setNom({ ...nom, description: e.target.value })} />
              </Field>
              <Field label="Based in" htmlFor="nc">
                <CountrySelect id="nc" value={nom.country} onChange={(c) => setNom({ ...nom, country: c })} />
              </Field>
              <label className="check small">
                <input type="checkbox" checked={nom.independent} onChange={(e) => setNom({ ...nom, independent: e.target.checked })} />
                Independent of Harbor
              </label>
              {independentAfter < 2 && <Note tone="bad">This would leave fewer than 2 independent custodians. The contract will reject it.</Note>}
              <button className="btn pri" disabled={!nom.name.trim() || !nom.country || independentAfter < 2}>
                Nominate
              </button>
              <span className="xs muted">
                Then: candidate accepts → 2 of 3 approve → {ROTATION_TIMELOCK_DAYS}-day public timelock → shares re-dealt.
              </span>
            </form>
          </section>
        </div>
      </div>
    </RoleShell>
  );
}
