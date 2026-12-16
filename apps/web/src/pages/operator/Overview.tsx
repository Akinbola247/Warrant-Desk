import { Link, useParams } from 'react-router-dom';
import { chain } from '../../lib/client';
import { useCouncil, useProposals, useWarrants } from '../../lib/queries';
import { ago } from '../../lib/format';
import { AccountLink, ErrorNote, Icon, Lifecycle, Loading, PageHead, Stat, Tag } from '../../ui/kit';
import { useBusinessReviews, useOpStatus } from './api';

function Check({ ok, label, help }: { ok: boolean; label: string; help: string }) {
  return (
    <li className={ok ? 'pass' : 'warn'}>
      <Icon name={ok ? 'checkCircle' : 'alert'} size={16} />
      <span className="grow">{label}<span>{help}</span></span>
      {ok ? <Tag tone="ok">Ready</Tag> : <Tag tone="warn">Not configured</Tag>}
    </li>
  );
}

function Queue({ to, icon, tone, title, count, help }: { to: string; icon: string; tone: 'warn' | 'info' | 'brand' | 'ok'; title: string; count: number; help: string }) {
  return (
    <Link className="r" to={to}>
      <span className={`ic-tile ${count ? tone : ''}`}><Icon name={icon} size={18} /></span>
      <span className="grow"><span className="t1">{title}</span><span className="t2">{help}</span></span>
      <span className={`count${count ? '' : ' mut'}`}>{count}</span>
      <Icon name="chevron" size={16} color="var(--faint)" />
    </Link>
  );
}

export default function Overview() {
  const { orgId } = useParams();
  const status = useOpStatus();
  const council = useCouncil();
  const warrants = useWarrants();
  const proposals = useProposals();
  const kyb = useBusinessReviews();
  if (status.isLoading) return <Loading />;
  if (status.error) return <ErrorNote error={status.error} />;
  const s = status.data!;
  const base = `/operator/${orgId}`;
  const pending = warrants.data?.warrants.filter((w) => w.status === 'pending').length ?? 0;
  const seats = council.data?.seats ?? [];
  const seated = seats.filter((x) => x.custodian).length;
  const accepted = seats.filter((x) => x.custodian?.accepted).length;
  const now = Date.now() / 1000;
  const all = proposals.data?.proposals ?? [];
  const executable = all.filter((p) => p.status === 'queued' && (p.executableAt ?? Infinity) <= now).length;
  const voting = all.filter((p) => p.status === 'open').length;
  const checks = [
    s.integrations.identityVerification, s.integrations.identityWebhook, s.integrations.email,
    s.signers.kyc, s.signers.admin, s.signers.operator, s.signers.complianceDesk, s.signers.relayerChannels > 0,
  ];
  const ready = checks.filter(Boolean).length;
  const phase = council.data?.phase;
  const soonest = s.upkeep.soonest[0];
  const upkeepOk = s.upkeep.running && !!soonest && !soonest.archived && (soonest.days_left ?? 0) >= 7;

  return (
    <div className="stack-l">
      <PageHead
        title="Operator console"
        sub="Onboard parties, run the services, and propose governance changes. The operator cannot approve a warrant or open a balance: custodians do."
        actions={<Link className="btn pri" to={`${base}/organizations?new=1`}><Icon name="plus" size={15} />Onboard an organization</Link>}
      />

      {phase === 'forming' && (
        <section className="card card-p">
          <div className="between" style={{ marginBottom: 14 }}>
            <div><h3>The council is forming</h3><p className="small muted">Seat three custodians, at least two independent of the operator. Nothing can be approved until all three accept and the key is generated.</p></div>
            <Link className="btn sec" to={`${base}/council`}>Council and rules <Icon name="arrow" size={14} /></Link>
          </div>
          <Lifecycle
            steps={[
              { label: 'Seat custodians', detail: `${seated} of 3 seated`, state: seated === 3 ? 'done' : 'now' },
              { label: 'Custodians accept', detail: `${accepted} of 3 accepted`, state: accepted === 3 ? 'done' : seated === 3 ? 'now' : 'todo' },
              { label: 'Key generation', detail: 'Run by the nodes', state: council.data?.auditorKey ? 'done' : accepted === 3 ? 'now' : 'todo' },
              { label: 'Council active', detail: 'Warrants can be decided', state: 'todo' },
            ]}
          />
        </section>
      )}

      <div className="grid2" style={{ alignItems: 'start' }}>
        <section className="card">
          <div className="card-h"><div className="grow"><h3>Work queues</h3><p>What is waiting on the operator or the custodians</p></div></div>
          <div className="rows">
            <Queue to={`${base}/organizations?tab=kyb`} icon="docCheck" tone="warn" title="Business verification" count={kyb.data?.pending.length ?? 0} help="Check registrations against the official register" />
            <Queue to={`${base}/council?tab=proposals`} icon="check" tone="brand" title="Proposals ready to execute" count={executable} help="Approved and past their timelock" />
            <Queue to={`${base}/council?tab=proposals`} icon="users" tone="info" title="Proposals in custodian vote" count={voting} help="Waiting on two of three custodians" />
            <Queue to="/public/log" icon="scale" tone="info" title="Warrants awaiting custodians" count={pending} help="Custodians decide; the operator cannot" />
          </div>
        </section>

        <section className="card">
          <div className="card-h"><div className="grow"><h3>Services</h3><p>{ready} of {checks.length} configured</p></div>{ready === checks.length ? <Tag tone="ok" icon="checkCircle">All ready</Tag> : <Tag tone="warn" icon="alert">Action needed</Tag>}</div>
          <div className="card-b">
            <ul className="checklist">
              <Check ok={s.integrations.identityVerification} label="Identity verification (Self)" help="People verify with their passport or ID card chip" />
              <Check ok={s.integrations.identityWebhook} label="Self webhook secret" help="Needed to accept verification results" />
              <Check ok={s.integrations.email} label="Email" help="Codes, invitations and holder notices" />
              <Check ok={s.signers.kyc} label="Compliance service key" help="Records verification results on-chain" />
              <Check ok={s.signers.admin} label="Admin key" help="Seats custodians while the council forms" />
              <Check ok={s.signers.operator} label="Operator key" help="Opens proposals, suspends authorities" />
              <Check ok={s.signers.complianceDesk} label="Compliance desk key" help="Maintains the deny list" />
              <Check ok={s.signers.relayerChannels > 0} label={`Relayer · ${s.signers.relayerChannels} channel${s.signers.relayerChannels === 1 ? '' : 's'}`} help="Pays network fees for passkey-signed calls" />
            </ul>
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-h">
          <div className="grow">
            <h3>Ledger upkeep</h3>
            <p>Contracts, their code and accounts stay on the ledger only while their rent is paid</p>
          </div>
          {!s.upkeep.running ? <Tag tone="warn" icon="alert">Not running</Tag>
            : !soonest ? <Tag tone="mut" icon="clock">First check pending</Tag>
            : upkeepOk ? <Tag tone="ok" icon="checkCircle">Healthy</Tag>
            : <Tag tone="bad" icon="alert">{soonest.archived ? 'Entry archived' : 'Expiring soon'}</Tag>}
        </div>
        {!s.upkeep.running ? (
          <div className="card-b small muted">Set relayer channels (RELAYER_SECRETS) so the API can pay rent. Without them, the contracts stop working when they expire.</div>
        ) : !soonest ? (
          <div className="card-b small muted">The first check runs when the API starts.</div>
        ) : (
          <>
            <div className="scroll-x">
              <table className="t">
                <thead><tr><th>Nearest to expiring</th><th>Kind</th><th className="right">Live for</th></tr></thead>
                <tbody>
                  {s.upkeep.soonest.map((e) => (
                    <tr key={e.kind + e.label}>
                      <th className="small">{e.label}</th>
                      <td className="small muted">{e.kind === 'code' ? 'Contract code' : 'Contract instance'}</td>
                      <td className="right small">{e.archived ? <Tag tone="bad">Archived</Tag> : <span className={(e.days_left ?? 0) < 7 ? 'bad-text' : ''}>{`${Math.max(0, e.days_left ?? 0).toFixed(1)} days`}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-f small muted">
              Every six hours the relayer extends anything due within 30 days to 90 days, and restores anything archived. {s.upkeep.watched} entries
              watched · checked {s.upkeep.checkedAt ? ago(s.upkeep.checkedAt) : 'never'} · {(Number(s.counts.rent_90d) / 1e7).toFixed(1)} XLM rent paid in 90 days
            </div>
          </>
        )}
      </section>

      <div className="section-h"><h3>Network</h3></div>
      <div className="stats">
        <Stat label="People" value={s.counts.users.toLocaleString()} icon="users" hint={`${s.counts.verified.toLocaleString()} verified · ${s.counts.in_review} in review`} />
        <Stat label="Accounts on Stellar" value={s.counts.accounts.toLocaleString()} icon="wallet" hint={s.counts.pending_accounts ? `${s.counts.pending_accounts} deploying` : 'None deploying'} />
        <Stat label="Relayed, last 24h" value={s.counts.relayed_24h.toLocaleString()} icon="activity" hint={`${(Number(s.counts.fees_24h) / 1e7).toFixed(3)} XLM in fees`} />
        <Stat label="Council" value={phase === 'active' ? `Epoch ${council.data?.epoch}` : phase === 'forming' ? 'Forming' : phase === 'resharing' ? 'Resharing' : '—'} icon="shield" hint={`${accepted} of 3 seats accepted`} />
      </div>

      <section className="card">
        <div className="card-h"><div className="grow"><h3>Event archive and contracts</h3><p>The archive indexes every contract event for the public log and statements.</p></div></div>
        {!s.archive.length ? <div className="card-b small muted">The archive has not synced yet.</div> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Stream</th><th>Ledger</th><th className="right">Updated</th></tr></thead>
              <tbody>
                {s.archive.map((a) => (
                  <tr key={a.stream}><th className="mono small">{a.stream}</th><td className="mono small">{a.ledger?.toLocaleString() ?? '—'}</td><td className="right small muted">{ago(a.updated_at)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="card-f row" style={{ gap: 20 }}>
          <span className="row-s">Registry <AccountLink id={chain.contracts.registry} /></span>
          <span className="row-s">Token <AccountLink id={chain.contracts.token} /></span>
          <span className="row-s">Policy <AccountLink id={chain.contracts.policy} /></span>
        </div>
      </section>
    </div>
  );
}
