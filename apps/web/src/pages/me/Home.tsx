import { useEffect, useState } from 'react';
import { type AccountRow, type Me, chain } from '../../lib/client';
import { plural, unixDate, periodOf } from '../../lib/format';
import { useTiers } from '../../lib/limits';
import { useMoney } from '../../lib/money';
import { useMe, useMyWarrants } from '../../lib/queries';
import { useSeen } from '../../lib/seen';
import { KIND_LABEL as WS_LABEL, homeOf, useAttention, waitingIn } from '../../lib/workspace';
import { Btn, Head, Note, Row, Rows, Sec, SetupList, Tag } from '../../ui/kit';
import { Activity, HoldNote, MoneyDialogs, type MoneyDialog, MoneyLoading, MoneyPanel } from '../../ui/money';
import { BankTransfers } from '../../ui/bank';

/** An authority is asking right now: what they want and where it stands. */
function OpenRequests() {
  const list = useMyWarrants().data?.warrants.filter((w) => w.status === 'pending' || w.status === 'approved') ?? [];
  if (!list.length) return null;
  const w = list[0];
  const p = periodOf(w);
  const yes = w.votes.filter((v) => v.approve).length;
  const action = <Btn sm kind="pri" to="/access">{list.length === 1 ? 'See the request' : 'See the requests'}</Btn>;
  if (list.length > 1) return <Note tone="warn" title={`${list.length} requests to see your records are open`} action={action}>The latest is warrant #{w.id} from {w.requesterName ?? 'an authority'}.</Note>;
  return (
    <Note tone="warn" title="An authority asked to see your records" action={action}>
      {w.requesterName ?? 'An authority'} filed warrant #{w.id} about your account for {p.from} to {p.to}. {w.status === 'approved'
        ? `It is approved. They can open those payments${w.expiresAt ? ` until ${unixDate(w.expiresAt)}` : ''}.`
        : `${yes ? 'One custodian has approved' : 'No custodian has approved it yet'}. Nothing has been opened.`}
    </Note>
  );
}

function Account({ me, account }: { me: Me; account: AccountRow }) {
  const canSign = me.passkeys.some((p) => p.credential_id === account.credential_id);
  const m = useMoney(account, canSign);
  const [open, show] = useState<MoneyDialog>(null);
  const [seen, mark] = useSeen(me.user.id);
  const tiers = useTiers();
  const test = chain.network === 'testnet';
  const verified = me.verification.status === 'approved';
  const sent = Boolean(seen['did-send']) || Boolean(m.wallet?.history.some((h) => h.kind === 'sent'));
  useEffect(() => {
    if (sent && !seen['did-send']) mark('did-send');
  }, [sent, seen, mark]);
  const needed = m.on === true && sent;
  const setup = !seen['hide-setup'] && m.on !== null && m.hold !== 'blocked' && m.hold !== 'other' && !(needed && verified);
  const limit = tiers.verified ? `Raises the monthly limit for moving money in and out${tiers.open ? ` from ${tiers.open}` : ''} to ${tiers.verified} USDC each way.` : `Removes the monthly limit${tiers.open ? ` of ${tiers.open} USDC` : ''} on moving money in and out.`;
  const waiting = m.hold === 'creating' || m.hold === 'failed' || m.hold === 'council';

  return (
    <>
      {m.hold === 'other' ? <Note tone="warn" title="You can look, but not pay, from here" action={<Btn sm to="/signin?next=/home">Sign in again</Btn>}>The passkey for this account is not the one you signed in with. Sign in again and choose that passkey, or “use a phone”.</Note> : <HoldNote m={m} />}
      <OpenRequests />
      {(setup || waiting) && (
        <SetupList
          onHide={needed ? () => mark('hide-setup') : undefined}
          items={[
            { title: 'Create your account', body: account.status === 'deployed' ? 'Done. Your passkey opens it.' : 'It is being created on Stellar. Your passkey opens it.', done: account.status === 'deployed', waiting: true },
            {
              title: 'Turn on private payments', done: m.on === true, waiting: waiting || m.on === null,
              body: `Lets people pay you${test ? ', and adds 10 test USDC so you can try sending. Your device asks for your passkey three times.' : '. Your device asks for your passkey.'}`,
              action: !waiting && m.on === false && <Btn sm kind="pri" disabled={m.busy} onClick={() => show('turnon')}>Turn on</Btn>,
            },
            {
              title: 'Send your first payment', done: sent, body: test ? 'Try a small amount. It is test money.' : 'Try a small amount first.',
              action: m.on && !waiting && (m.wallet ? <Btn sm kind="pri" first="send" disabled={m.busy} onClick={() => show('send')}>Send</Btn> : !m.opening && <Btn sm disabled={m.busy} onClick={m.unlock}>Show balance first</Btn>),
            },
            { title: 'Verify your identity', done: verified, body: `Optional. ${limit} ${me.verification.method === 'desk' ? 'A person at Warrant Desk checks your passport or ID card.' : 'About 2 minutes with your passport or ID card.'}`, action: <Btn sm to="/verify">Verify</Btn> },
          ]}
        />
      )}
      {!waiting && m.on !== false || m.wallet || (m.pub ?? 0n) > 0n ? (
        <>
          <MoneyPanel m={m} show={show} verified={verified} verifyTo="/verify" />
          <BankTransfers m={m} onResume={(id) => show(`bankout:${id}`)} />
          <Activity m={m} show={show} />
        </>
      ) : waiting && (
        <Sec title="Meanwhile">
          <Rows><Row icon="globe" title="Read the public record" to="/public/log">See who has asked to look at records, and what was decided.</Row></Rows>
        </Sec>
      )}
      <MoneyDialogs m={m} open={open} show={show} faucetTo="/faucet" />
    </>
  );
}

export default function Home() {
  const me = useMe().data!;
  const { items, badges, incomplete } = useAttention();
  const personal = me.accounts.find((a) => a.org_id === null);
  // Requests about this person's records have their own note above.
  const tasks = items.filter((i) => i.id !== 'notices');
  const [seen] = useSeen(me.user.id);
  const first = me.user.name.split(/\s+/)[0];

  return (
    <>
      <Head title={seen['did-send'] || Date.now() - Date.parse(me.user.created_at) > 86_400_000 ? `Hello, ${first}` : `Welcome, ${first}`} />
      {personal ? <Account key={personal.address} me={me} account={personal} /> : <MoneyLoading />}
      {(tasks.length > 0 || incomplete) && (
        <Sec title="Needs you" sub="Here, or in an organization you belong to.">
          {tasks.length > 0 && <Rows>{tasks.map((i) => <Row key={i.id} icon={i.icon} tone={i.tone} title={i.title} to={i.to} right={<span className="fine-i">{i.cta}</span>}>{i.org?.legal_name ?? 'Personal'}{i.detail && `. ${i.detail}`}</Row>)}</Rows>}
          {incomplete && <p className="fine">Some of these could not be loaded. We will try again shortly.</p>}
        </Sec>
      )}
      {me.organizations.length > 0 && (
        <Sec title="Your organizations">
          <Rows>
            {me.organizations.map((o) => {
              const n = waitingIn(badges, o);
              return <Row key={o.id} icon="org" title={o.legal_name} to={homeOf({ kind: o.kind, org: o })} right={n ? <Tag tone="warn">{plural(n, 'thing')} waiting</Tag> : undefined}>{WS_LABEL[o.kind]}. You are {/^[aeiou]/.test(o.role) ? 'an' : 'a'} {o.role}</Row>;
            })}
          </Rows>
        </Sec>
      )}
    </>
  );
}
