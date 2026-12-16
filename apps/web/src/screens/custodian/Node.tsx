import { acceptNomination, custodianOf, requesterOf, setNodeOnline, useStore, ROTATION_TIMELOCK_DAYS } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, range, short } from '../../lib/format';
import { Icon, KV, Note, PageHead, Tag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function CustodianNode() {
  const s = useStore();
  const me = custodianOf(s, s.session.custodianId);
  if (!me) return <RoleShell role="custodian">{null}</RoleShell>;
  const released = s.warrants.filter((w) => w.disclosure && w.approvals.some((a) => a.custodianId === me.id));
  const online = s.custodians.filter((c) => c.status === 'active' && c.nodeOnline).length;

  if (me.status === 'candidate') {
    return (
      <RoleShell role="custodian">
        <PageHead title={me.name} sub={`Nominated by ${s.operator.name} to replace ${custodianOf(s, me.replaces ?? '')?.name ?? 'a custodian'}`} actions={<Tag tone="warn">Candidate</Tag>} />
        <div className="card card-p stack" style={{ maxWidth: 760 }}>
          <h3>Joining the council</h3>
          <ol className="flow">
            <li><span><strong>Accept the nomination</strong> with your own passkey and start your node. {me.accepted && <Tag tone="ok">Done</Tag>}</span></li>
            <li><span><strong>2 of 3 current custodians approve</strong> · {me.approvals?.length ?? 0} so far</span></li>
            <li><span><strong>{ROTATION_TIMELOCK_DAYS}-day timelock</strong>, so anyone can object publicly {me.activatesAt && <Tag>ends {date(me.activatesAt)}</Tag>}</span></li>
            <li><span><strong>Shares re-dealt</strong>: you receive share #{me.share}; the old share stops working. The auditor public key doesn't change.</span></li>
          </ol>
          {!me.accepted ? (
            <button className="btn pri" onClick={() => acceptNomination(me.id)}>
              <Icon name="fingerprint" /> Accept with passkey and start node
            </button>
          ) : (
            <Note tone="ok" title="Accepted">Waiting for the council. Switch to a current custodian and approve under Council votes.</Note>
          )}
        </div>
      </RoleShell>
    );
  }

  return (
    <RoleShell role="custodian">
      <PageHead title="My node" sub="Your node holds your key share. It only answers requests that match an approved warrant." />
      <div className="split">
        <div className="stack-l">
          <section className="card card-p stack">
            <div className="between">
              <h3>Node status</h3>
              <Tag tone={me.nodeOnline ? 'ok' : 'bad'}>{me.nodeOnline ? 'Online' : 'Offline'}</Tag>
            </div>
            <KV
              rows={[
                ['Custodian', `${me.name} · ${me.independent ? 'independent' : "operator's own team"}`],
                ['Based in', countryName(me.country)],
                ['Key share', `#${me.share} of 3 · threshold 2`],
                ['Council nodes online', `${online} of 3 (2 needed to disclose)`],
              ]}
            />
            <button className="btn sec" style={{ alignSelf: 'flex-start' }} onClick={() => setNodeOnline(me.id, !me.nodeOnline)}>
              <Icon name={me.nodeOnline ? 'pause' : 'refresh'} /> {me.nodeOnline ? 'Take node offline (maintenance)' : 'Bring node online'}
            </button>
          </section>
          <section className="card">
            <div className="card-h">
              <h3>Partial decryptions released</h3>
            </div>
            <table className="t">
              <thead>
                <tr>
                  <th>Warrant</th>
                  <th>Account</th>
                  <th>Range only</th>
                  <th>To</th>
                </tr>
              </thead>
              <tbody>
                {released.map((w) => (
                  <tr key={w.id}>
                    <th>#{w.id}</th>
                    <td className="mono">{short(w.subject)}</td>
                    <td>{range(w.from, w.to)}</td>
                    <td>{requesterOf(s, w.requesterId)?.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <aside className="stack">
          <div className="card card-p stack-s small">
            <span className="lbl">The rule your node enforces</span>
            <p className="muted">
              For every request, the node reads the warrant from the registry contract and checks: approved by 2 of 3, not expired, same account,
              dates inside the range. If any fails it refuses, and the refusal is logged publicly.
            </p>
          </div>
          <Note tone="info" title="One node down is fine">
            Any 2 of 3 can disclose. If two are down, warrants wait; nothing can be decrypted with one share.
          </Note>
        </aside>
      </div>
    </RoleShell>
  );
}
