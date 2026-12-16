import { Link } from 'react-router-dom';
import { type AccountRow, type Me, chain } from '../../lib/client';
import { useCouncil, useMe, useMyWarrants } from '../../lib/queries';
import { KIND_LABEL, homeOf, useAttention } from '../../lib/workspace';
import { ago } from '../../lib/format';
import { AccountLink, Banner, Empty, Icon, Tag, TxLink, WarrantTag } from '../../ui/kit';
import { VerificationTag } from '../../ui/verify';
import { WsMark } from '../../ui/shell';

export function AccountStatus({ a }: { a: AccountRow | Me['accounts'][number] }) {
  return a.status === 'deployed' ? <Tag tone="ok" icon="check">Live on Stellar</Tag> : a.status === 'pending' ? <Tag tone="warn" icon="clock">Deploying</Tag> : <Tag tone="bad" icon="x">Deployment failed</Tag>;
}

export function AccountCard({ a, title }: { a: AccountRow | Me['accounts'][number]; title: string }) {
  return (
    <div className="card card-p stack-s">
      <div className="between"><span className="lbl">{title}</span><AccountStatus a={a} /></div>
      <AccountLink id={a.address} />
      <p className="small muted">
        {a.status === 'deployed' ? <>Smart account controlled by a passkey. Created in <TxLink tx={a.deploy_tx} />.</> : a.status === 'pending' ? 'Being created on Stellar. This takes a few seconds; the operator pays the fee.' : 'The operator retries automatically. If this persists, contact support.'}
      </p>
    </div>
  );
}

const TONE_TILE = { warn: 'warn', info: 'info', bad: 'bad', brand: 'brand' } as const;

export default function Home() {
  const me = useMe().data!;
  const council = useCouncil();
  const mine = useMyWarrants();
  const { items, badges, pending, incomplete } = useAttention();
  const personal = me.accounts.find((a) => a.org_id === null);
  const latest = mine.data?.warrants[0];
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const orgCount = (id: string, kind: string) => (kind === 'operator' ? badges.operator ?? 0 : (badges[`review:${id}`] ?? 0) + (badges[`council:${id}`] ?? 0) + (badges[`collect:${id}`] ?? 0));

  return (
    <div className="desk-overview">
      <header className="desk-overview-head">
        <div>
          <h1>Overview</h1>
          <p>Personal workspace <span aria-hidden="true">/</span> {today}</p>
        </div>
        <Link className="btn pri" to="/wallet"><Icon name="wallet" size={17} /> Open wallet</Link>
      </header>

      {council.data && council.data.phase !== 'active' && (
        <Banner
          tone="info"
          icon="users"
          title={council.data.phase === 'forming' ? 'The custodian council is forming' : 'The custodians are refreshing their key shares'}
          action={<Link className="btn sm sec" to="/public/council">View council</Link>}
        >
          {council.data.phase === 'forming'
            ? 'Confidential balances open once three custodians, two of them independent of the operator, have generated the auditor key together.'
            : 'Warrants can still be filed; disclosures resume when the new shares are posted.'}
        </Banner>
      )}

      <div className="desk-overview-grid">
        <section className="card desk-queue" aria-labelledby="desk-attention">
          <div className="card-h">
            <div className="grow"><h2 id="desk-attention">Needs your attention</h2><p>Tasks for you and your organizations.</p></div>
            {items.length > 0 && <span className="count warn">{items.length}</span>}
          </div>
          {!items.length && (
            <Empty icon={pending ? 'clock' : incomplete ? 'alert' : 'checkCircle'} title={pending ? 'Checking for tasks…' : incomplete ? 'Couldn’t load all tasks' : 'You’re all caught up'}>
              {!pending && !incomplete && 'Warrants to review, proposals to vote on, and notices about your records will appear here.'}
            </Empty>
          )}
          {items.length > 0 && (
            <ul className="desk-task-list">
              {items.map((i) => (
                <li key={i.id}>
                  <Link to={i.to} className="desk-task">
                    <span className={`ic-tile sm ${TONE_TILE[i.tone]}`}><Icon name={i.icon} size={16} /></span>
                    <span className="desk-task-copy">
                      <strong>{i.title}</strong>
                      <span>{i.org?.legal_name ?? 'Personal'}{i.detail && <> · {i.detail}</>}</span>
                    </span>
                    <span className="desk-task-action">{i.cta}<Icon name="chevron" size={15} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {items.length > 0 && (pending || incomplete) && <p className="desk-queue-status" role="status">{pending ? 'Checking for more tasks…' : 'Some tasks couldn’t be loaded.'}</p>}
        </section>

        <section className="card desk-status" aria-labelledby="desk-account">
          <div className="card-h"><h2 id="desk-account">Account at a glance</h2></div>
          <div className="desk-status-item">
            <div className="desk-status-label"><h3><Icon name="wallet" size={16} /> Stellar account</h3>{personal && <AccountStatus a={personal} />}</div>
            {personal ? <AccountLink id={personal.address} /> : <p>No personal account yet.</p>}
          </div>
          <div className="desk-status-item">
            <div className="desk-status-label"><h3><Icon name="scan" size={16} /> Identity</h3><VerificationTag v={me.verification} /></div>
            <Link to="/verify">View verification <Icon name="arrow" size={14} /></Link>
          </div>
          <div className="desk-status-item">
            <div className="desk-status-label"><h3><Icon name="eye" size={16} /> Record access</h3>{mine.data && <Tag tone={mine.data.warrants.length ? 'warn' : 'mut'}>{mine.data.warrants.length} warrant{mine.data.warrants.length === 1 ? '' : 's'}</Tag>}</div>
            {latest ? <p className="row-s">#{latest.id}{latest.requesterName && ` · ${latest.requesterName}`} <WarrantTag status={latest.status} /></p>
              : <p>{mine.isError ? 'Couldn’t load access history.' : mine.isPending ? 'Checking access history…' : 'No warrants visible for your account.'}</p>}
            <Link to="/access">View access history <Icon name="arrow" size={14} /></Link>
          </div>
          {chain.network === 'testnet' && (
            <div className="desk-status-item">
              <div className="desk-status-label"><h3><Icon name="download" size={16} /> Test USDC</h3></div>
              <p>10 USDC a day, so you can try a payment. It is not real money.</p>
              <Link to="/faucet">Open the faucet <Icon name="arrow" size={14} /></Link>
            </div>
          )}
        </section>
      </div>

      {me.organizations.length > 0 && (
        <section className="stack desk-orgs" aria-labelledby="desk-organizations">
          <div className="section-h"><div><h2 id="desk-organizations">Organization workspaces</h2><p>Open a workspace to see its tools and tasks.</p></div></div>
          <div className="desk-org-list">
            {me.organizations.map((o) => {
              const n = orgCount(o.id, o.kind);
              return (
                <Link key={o.id} to={homeOf({ kind: o.kind, org: o })} className="card card-p rowlink-block desk-org">
                  <WsMark ws={o.kind} name={o.legal_name} />
                  <span className="grow stack-xs" style={{ minWidth: 0 }}>
                    <b className="ellipsis" style={{ fontWeight: 600 }}>{o.legal_name}</b>
                    <span className="small muted">{KIND_LABEL[o.kind]} · {o.role}</span>
                  </span>
                  {n ? <span className="count warn">{n}</span> : <Icon name="chevron" size={16} color="var(--faint)" />}
                </Link>
              );
            })}
          </div>
        </section>
      )}
      <p className="xs faint">Signed in as {me.user.email} · joined {ago(me.user.created_at)}</p>
    </div>
  );
}
