import { Link, useNavigate } from 'react-router-dom';
import { accountOf, custodianOf, isEmbargoed, profileFor, requesterOf, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, daysBetween, range, short } from '../../lib/format';
import { Empty, Icon, Note, PageHead, Tag, VoteDots } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function CustodianInbox() {
  const s = useStore();
  const nav = useNavigate();
  const me = custodianOf(s, s.session.custodianId);
  if (!me)
    return (
      <RoleShell role="custodian">
        <PageHead title="No custodian selected" />
      </RoleShell>
    );
  if (me.status === 'candidate')
    return (
      <RoleShell role="custodian">
        <PageHead title={me.name} sub="You are a candidate custodian. You can't vote on warrants until your share is dealt." actions={<Link className="btn pri" to="/custodian/node">Open my node</Link>} />
      </RoleShell>
    );

  const pending = s.warrants.filter((w) => w.status === 'pending').sort((a, b) => a.filedAt.localeCompare(b.filedAt));
  const mineToDo = pending.filter((w) => ![...w.approvals, ...w.rejections].some((a) => a.custodianId === me.id));

  return (
    <RoleShell role="custodian">
      <PageHead
        title="Warrant inbox"
        sub={`${me.name} · ${me.description} · holds key share #${me.share} of 3`}
        actions={<Tag tone={mineToDo.length ? 'warn' : 'ok'}>{mineToDo.length ? `${mineToDo.length} waiting for you` : 'Nothing waiting'}</Tag>}
      />
      <div className="stack-l">
        <Note tone="info" icon="key" title="What you decide">
          Whether this authority, with this document, should see this one account for this date range. You never see balances or payments; when 2
          of 3 approve, your node releases its part of the key for that range only.
        </Note>
        <section className="card scroll-x">
          <table className="t">
            <thead>
              <tr>
                <th>Warrant</th>
                <th>Authority</th>
                <th>Account</th>
                <th>Date range</th>
                <th>Votes</th>
                <th>You</th>
              </tr>
            </thead>
            <tbody>
              {pending.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <Empty>No open warrants.</Empty>
                  </td>
                </tr>
              )}
              {pending.map((w) => {
                const r = requesterOf(s, w.requesterId);
                const subj = accountOf(s, w.subject);
                const rule = subj && r ? profileFor(s, subj.country).rules[r.kind] : undefined;
                const voted = [...w.approvals, ...w.rejections].find((a) => a.custodianId === me.id);
                const days = daysBetween(w.from, w.to);
                return (
                  <tr key={w.id} className="click" onClick={() => nav(`/custodian/warrants/${w.id}`)}>
                    <th>
                      <Link to={`/custodian/warrants/${w.id}`}>#{w.id}</Link>
                      <div className="xs muted">filed {date(w.filedAt)}</div>
                    </th>
                    <td>
                      {r?.name}
                      <div className="xs muted">{w.basis}</div>
                    </td>
                    <td>
                      <span className="mono">{short(w.subject)}</span>
                      <div className="xs muted">{countryName(subj?.country ?? 'ZZ')}</div>
                    </td>
                    <td>
                      {range(w.from, w.to)}
                      <div className="xs muted">
                        {days} days{rule?.maxWindowDays ? ` of max ${rule.maxWindowDays}` : ''}
                        {isEmbargoed(w) && ' · embargoed'}
                      </div>
                    </td>
                    <td>
                      <VoteDots yes={w.approvals.length} no={w.rejections.length} />
                    </td>
                    <td>{voted ? <Tag tone={w.approvals.includes(voted) ? 'ok' : 'bad'}>{w.approvals.includes(voted) ? 'Approved' : 'Rejected'}</Tag> : <Tag tone="warn" icon="clock">Your vote</Tag>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
        <div className="row small muted">
          <Icon name="users" size={16} /> Council: {s.custodians.filter((c) => c.status === 'active').map((c) => `${c.name}${c.independent ? '' : ' (operator)'}`).join(' · ')}
        </div>
      </div>
    </RoleShell>
  );
}
