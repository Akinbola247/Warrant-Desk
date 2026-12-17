import { Link } from 'react-router-dom';
import { type AccountRow, type Me, chain } from '../../lib/client';
import { useCouncil, useMe, useMyWarrants } from '../../lib/queries';
import { KIND_LABEL, homeOf, useAttention } from '../../lib/workspace';
import { ago } from '../../lib/format';
import { AccountLink, Banner, Icon, Loading, Tag, TxLink, WarrantTag } from '../../ui/kit';
import { VerificationTag } from '../../ui/verify';
import { WalletPanel } from '../../ui/WalletPanel';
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
  const { items: attention, badges, pending, incomplete } = useAttention();
  const items = attention.filter((i) => i.id !== 'verify');
  const personal = me.accounts.find((a) => a.org_id === null);
  const latest = mine.data?.warrants[0];
  const orgCount = (id: string, kind: string) => (kind === 'operator' ? badges.operator ?? 0 : (badges[`review:${id}`] ?? 0) + (badges[`council:${id}`] ?? 0) + (badges[`collect:${id}`] ?? 0));

  const canSign = personal ? me.passkeys.some((p) => p.credential_id === personal.credential_id) : false;

  return (
    <div className="desk-overview">
      <header className="desk-overview-head">
        <div>
          <h1>Home</h1>
          <p>Your confidential USDC. The balance is encrypted. Only you can read it, and an authority only with an approved warrant.</p>
        </div>
      </header>

      {council.data && council.data.phase !== 'active' && (
        <Banner
          tone="info"
          icon="users"
          title={council.data.phase === 'forming' ? 'The custodian council is forming' : 'The custodians are refreshing their key shares'}
          action={<Link className="btn sm sec" to="/public/council">View council</Link>}
        >
          {council.data.phase === 'forming'
            ? 'Your balance can be opened once three custodians, two of them independent of the operator, have created the key together. Until then you can still look around.'
            : 'Warrants can still be filed. Opening a record resumes when the new key shares are posted.'}
        </Banner>
      )}

      {personal ? (
        <WalletPanel account={personal} verification={me.verification} canSign={canSign} verifyLink="/verify" />
      ) : (
        <Loading what="Preparing your account" />
      )}

      {(items.length > 0 || pending || incomplete) && (
        <section className="card desk-queue" aria-labelledby="desk-attention">
          <div className="card-h">
            <div className="grow"><h2 id="desk-attention">Needs you</h2><p>Things waiting on you, here or in an organization you belong to.</p></div>
            {items.length > 0 && <span className="count warn">{items.length}</span>}
          </div>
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
          {(pending || incomplete) && <p className="desk-queue-status" role="status">{pending ? 'Checking for more…' : 'Some of these could not be loaded.'}</p>}
        </section>
      )}

      <section className="stack-s" aria-labelledby="how-it-works">
        <div className="section-h"><h2 id="how-it-works">How this works</h2></div>
        <div className="grid3">
          <div className="card card-p stack-s">
            <span className="ic-tile sm brand"><Icon name="download" size={15} /></span>
            <b>1. Get USDC</b>
            <p className="small muted">{chain.network === 'testnet' ? 'Take 10 test USDC a day. It is not real money. Or receive USDC at your deposit address.' : 'Receive USDC at your deposit address.'}</p>
            {chain.network === 'testnet' && <Link className="row-s" to="/faucet" style={{ fontSize: 14 }}>Get test USDC <Icon name="arrow" size={14} /></Link>}
          </div>
          <div className="card card-p stack-s">
            <span className="ic-tile sm"><Icon name="lock" size={15} /></span>
            <b>2. Turn on private payments</b>
            <p className="small muted">{chain.network === 'testnet' ? 'Confirm your passkey on this page. That publishes your key, so people can pay you, and adds 10 test USDC you can send.' : 'Confirm your passkey on this page. That publishes your key, so people can pay you before this account holds any USDC.'}</p>
          </div>
          <div className="card card-p stack-s">
            <span className="ic-tile sm"><Icon name="scale" size={15} /></span>
            <b>3. A warrant is the only way in</b>
            <p className="small muted">An authority names one account and one period. Two of three custodians must agree. You are told, and it shows under My records.</p>
            <Link className="row-s" to="/access" style={{ fontSize: 14 }}>My records <Icon name="arrow" size={14} /></Link>
          </div>
        </div>
      </section>

      <section className="card desk-status" aria-labelledby="desk-account">
        <div className="card-h"><h2 id="desk-account">Your account</h2></div>
        <div className="desk-status-item">
          <div className="desk-status-label"><h3><Icon name="scan" size={16} /> Identity</h3><VerificationTag v={me.verification} /></div>
          <p>{me.verification.status === 'approved' ? 'Verified. Your name is now fixed, and your monthly limit is higher.' : 'Optional until you want a higher monthly limit, or to act for a business. You can correct your name until then.'}</p>
          <Link to="/verify">{me.verification.status === 'approved' ? 'View identity' : 'Verify identity'} <Icon name="arrow" size={14} /></Link>
        </div>
        <div className="desk-status-item">
          <div className="desk-status-label"><h3><Icon name="eye" size={16} /> My records</h3>{mine.data && <Tag tone={mine.data.warrants.length ? 'warn' : 'mut'}>{mine.data.warrants.length} warrant{mine.data.warrants.length === 1 ? '' : 's'}</Tag>}</div>
          {latest ? <p className="row-s">#{latest.id}{latest.requesterName && ` · ${latest.requesterName}`} <WarrantTag status={latest.status} /></p>
            : <p>{mine.isError ? 'Could not load this.' : mine.isPending ? 'Checking…' : 'No authority has asked to see your account.'}</p>}
          <Link to="/access">See who looked <Icon name="arrow" size={14} /></Link>
        </div>
      </section>

      {me.organizations.length > 0 && (
        <section className="stack desk-orgs" aria-labelledby="desk-organizations">
          <div className="section-h"><div><h2 id="desk-organizations">Organizations</h2><p>Open one for its own wallet, warrants, or reviews.</p></div></div>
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
