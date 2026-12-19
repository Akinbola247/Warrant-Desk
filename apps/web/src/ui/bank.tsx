/**
 * Bank transfers through the network's Stellar anchor. The anchor's own page
 * takes the amount and bank details in a window of its own (anchors do not
 * allow being framed); this dialog signs in with the passkey, opens that
 * page, follows the transfer, and then either moves the USDC that arrived
 * into the private balance, or pays the anchor what it is waiting for.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type AnchorTransaction, anchorClient, bankAnchor, isFinal, statusWords, storedToken, withToken } from '../lib/anchor';
import { chain } from '../lib/client';
import { dateTime, usdc } from '../lib/format';
import { useMonth } from '../lib/limits';
import type { Money } from '../lib/money';
import { useRequests } from '../lib/requests';
import { STEP, WITHDRAW_PLAN } from '../lib/wallet';
import { Btn, Checks, Dialog, ErrorNote, Flow, KV, Lnk, Note, Sec, Table, Tag, Track, TxLink, type TrackStep, useAction } from './kit';

export type BankKind = 'deposit' | 'withdraw';
const NAME = bankAnchor?.name ?? 'the anchor';
const test = chain.network === 'testnet';

const stroops = async (amount?: string | null) => {
  if (!amount) return 0n;
  const { stroopsOf } = await import('@warrant-desk/chain');
  return stroopsOf(amount);
};
const amountText = (a?: string | null) => (a ? `${Number(a).toFixed(2)} USDC` : '—');

function useLimits(kind: BankKind) {
  return useQuery({ queryKey: ['anchor-limits', kind], queryFn: async () => (await anchorClient()).limits(kind), staleTime: 10 * 60_000, enabled: Boolean(bankAnchor) });
}

/** Where a transfer stands, as a short track. */
function steps(kind: BankKind, t: AnchorTransaction | undefined, paid: boolean, moved: boolean): TrackStep[] {
  const st = t?.status ?? 'incomplete';
  const bad = ['error', 'expired', 'refunded', 'no_market', 'too_small', 'too_large'].includes(st);
  const formDone = st !== 'incomplete';
  if (kind === 'deposit') {
    const arrived = st === 'completed';
    return [
      { title: `Fill in ${NAME}’s form`, detail: 'Amount and your details, on its page', state: formDone ? 'done' : 'now' },
      { title: 'The anchor sends USDC', detail: formDone && !arrived && !bad ? statusWords(t!, NAME) : undefined, state: bad ? 'bad' : arrived ? 'done' : formDone ? 'now' : 'todo' },
      { title: 'It moves into your private balance', detail: 'Your passkey confirms twice', state: moved ? 'done' : arrived ? 'now' : 'todo' },
    ];
  }
  const waiting = st === 'pending_user_transfer_start';
  const done = st === 'completed';
  return [
    { title: `Fill in ${NAME}’s form`, detail: 'Amount and bank details, on its page', state: formDone ? 'done' : 'now' },
    { title: 'Send the USDC to the anchor', detail: 'From your balance, with your passkey', state: paid || (formDone && !waiting && !bad) ? 'done' : waiting ? 'now' : bad ? 'bad' : 'todo' },
    { title: 'The anchor pays your bank', detail: (paid || (formDone && !waiting)) && !done && !bad ? statusWords(t!, NAME) : undefined, state: bad ? 'bad' : done ? 'done' : paid || (formDone && !waiting) ? 'now' : 'todo' },
  ];
}

export function BankDialog({ m, kind, resume, onClose }: { m: Money; kind: BankKind; resume?: string; onClose: () => void }) {
  const [started, setStarted] = useState<{ id: string; url?: string } | null>(resume ? { id: resume } : null);
  const [connecting, setConnecting] = useState<string[]>([]);
  const [t, setT] = useState<AnchorTransaction>();
  const [opened, setOpened] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [paid, setPaid] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const [follow, setFollow] = useState<unknown>(null);
  const popup = useRef<Window | null>(null);
  const autoMoved = useRef(false);
  const limits = useLimits(kind).data;
  const month = useMonth(m.account.address).data;
  const deposit = kind === 'deposit';
  const qc = useQueryClient();
  const lastStatus = useRef<string | null>(null);

  const begin = useAction(async () => {
    setConnecting([]);
    const progress = (s: string) => setConnecting((p) => [...p, s]);
    const c = await anchorClient();
    const r = await withToken(m.account, (token) => c.start(kind, token, m.account.address), progress);
    setStarted(r);
  });

  // Follow the transfer on the anchor's side.
  useEffect(() => {
    if (!started) return;
    let gone = false;
    const tick = async () => {
      try {
        const c = await anchorClient();
        const tx = await withToken(m.account, (token) => c.transaction(token, started.id));
        if (gone) return;
        setT(tx);
        setFollow(null);
        // Keep the Bank transfers list in step with what this dialog sees.
        if (tx.status !== lastStatus.current) {
          lastStatus.current = tx.status;
          void qc.invalidateQueries({ queryKey: ['anchor-transfers'] });
        }
        // The form is done: its window has served its purpose.
        if (tx.status !== 'incomplete' && popup.current && !popup.current.closed) popup.current.close();
      } catch (e) {
        if (!gone) setFollow(e);
      }
    };
    void tick();
    const timer = setInterval(() => { if (!document.hidden) void tick(); }, 3000);
    return () => { gone = true; clearInterval(timer); };
  }, [started, m.account, qc]);

  // A deposit that has arrived moves into the private balance, once.
  useEffect(() => {
    if (!deposit || t?.status !== 'completed' || autoMoved.current || m.busy || !m.on || m.hold) return;
    autoMoved.current = true;
    void m.moveIn().then((ok) => ok && setMoved(true));
  }, [deposit, t?.status, m]);

  const openForm = () => {
    if (!started?.url) return;
    const w = window.open(started.url, 'wd-anchor', 'popup,width=480,height=780');
    popup.current = w;
    setBlocked(!w);
    setOpened(true);
  };

  const pay = async () => {
    if (!t) return;
    const { withdrawDestination } = await import('@warrant-desk/chain');
    const token = storedToken(m.account.address);
    if (!token) throw new Error(`Sign in to ${NAME} again: open this transfer from the list below.`);
    const r = await m.payAnchor(withdrawDestination(t), await stroops(t.amount_in), { id: t.id, token });
    if (r?.waiting) setWaiting(r.waiting.message);
    else if (r) setPaid(r.tx ?? 'sent');
  };
  const payAction = useAction(pay);

  // What the withdrawal will take from where.
  const [need, setNeed] = useState<bigint | null>(null);
  useEffect(() => { void stroops(t?.amount_in).then(setNeed); }, [t?.amount_in]);
  const pub = m.pub ?? 0n;
  const spend = m.wallet?.state.spend.v ?? null;
  const fromPrivate = need !== null ? (need > pub ? need - pub : 0n) : null;
  const leftThisMonth = month?.limit != null ? (month.limit > month.out ? month.limit - month.out : 0n) : null;
  const short = fromPrivate !== null && spend !== null && fromPrivate > spend;
  const overLimit = fromPrivate !== null && leftThisMonth !== null && fromPrivate > leftThisMonth;

  const st = t?.status;
  const finished = t ? isFinal(t) : false;
  const bankFlow = m.flow?.key === 'bank';
  const moveFlow = m.flow?.key === 'movein';
  const title = deposit ? 'Add money from a bank' : 'Send money to a bank';

  let body;
  if (!started) {
    body = (
      <>
        <Checks items={[
          ['ok', `${NAME} handles the bank side`, `You enter the amount and ${deposit ? 'your details' : 'your bank details'} on its own page, in a window it opens. Warrant Desk does not see what you type there.`],
          deposit
            ? ['warn', 'The amount is public when it arrives', 'It arrives as ordinary USDC, then moves into your private balance on its own. Your passkey confirms that twice.']
            : ['warn', 'The amount is public', 'Money sent to a bank leaves your private balance as ordinary USDC, as with any withdrawal.'],
          ['ok', 'No network fees', `Warrant Desk pays them. ${NAME} shows its own fee on its page before you agree.`],
          test && ['ok', 'This is Stellar’s test anchor', deposit ? 'No real bank is involved. It sends test USDC, and shows a test fee.' : 'No real bank is involved, and no real money is paid out.'],
          limits && limits.min !== undefined && limits.max !== undefined && ['ok', `${limits.min} to ${limits.max} USDC per transfer`, `${NAME}’s limits.`],
        ]} />
        {!storedToken(m.account.address) && <p className="fine">Your device asks for your passkey once, to sign in to {NAME} for this account. The sign-in lasts a day.</p>}
        {limits && !limits.enabled && <Note tone="warn" title={`${NAME} is not taking ${deposit ? 'deposits' : 'withdrawals'} right now`}>Try again later.</Note>}
        {(begin.busy || begin.error != null) && <Flow steps={connecting.length ? connecting : ['Connecting to the anchor']} error={begin.error} />}
      </>
    );
  } else {
    body = (
      <>
        <Track steps={steps(kind, t, Boolean(paid), moved)} />
        {st === 'incomplete' || (!t && !resume) ? (
          started.url ? (
            opened ? (
              <Note tone="info" title={`Finish the form in ${NAME}’s window`} action={<Btn sm onClick={openForm}>Open it again</Btn>}>
                {blocked ? <>Your browser blocked the window. <Lnk href={started.url}>Open the form in a new tab</Lnk>, then come back here.</> : 'This page follows along and continues when you submit it.'}
              </Note>
            ) : <Note tone="info" title={`Next: ${NAME}’s form`}>It opens in a small window of its own.</Note>
          ) : <Note tone="info" title="The form was not finished">Start a new transfer to try again.</Note>
        ) : null}
        {!deposit && st === 'pending_user_transfer_start' && waiting && (
          <Note tone="info" title="Waiting for approval">{waiting} Nothing has been paid to {NAME} yet. Once approved, Warrant Desk pays it, and {NAME} carries on with the transfer. You can close this window.</Note>
        )}
        {!deposit && st === 'pending_user_transfer_start' && !paid && !waiting && (
          <>
            <KV rows={[
              ['Send to the anchor', <b>{amountText(t?.amount_in)}</b>],
              t?.amount_fee ? ['Anchor’s fee', amountText(t.amount_fee)] : null,
              t?.amount_out ? ['Your bank receives', `${Number(t.amount_out).toFixed(2)} (in the bank’s currency)`] : null,
              fromPrivate !== null && ['Taken from', fromPrivate === 0n ? 'Public money already in this account' : pub > 0n ? `${usdc(pub)} public money, ${usdc(fromPrivate)} from your private balance` : 'Your private balance'],
              ['Network fee', 'None. Warrant Desk pays it'],
            ]} />
            {spend === null && <Note tone="info" title="Show your balance first" action={<Btn sm onClick={m.unlock} disabled={m.busy}>Show balance</Btn>}>So the payment can be built from it.</Note>}
            {short && <Note tone="bad" title="Not enough money for this">You have {usdc((spend ?? 0n) + pub)} available. The anchor will let this request expire; start a new one for less.</Note>}
            {overLimit && <Note tone="bad" title="Over this month’s limit">You can withdraw {usdc(leftThisMonth!)} more this month. Start a new transfer for less, or verify to raise the limit.</Note>}
            {(bankFlow || payAction.error != null) && <Flow steps={bankFlow ? m.flow!.steps : []} plan={fromPrivate ? [...WITHDRAW_PLAN, STEP.toBank, STEP.wait] : [STEP.toBank, STEP.wait]} error={payAction.error ?? (bankFlow ? m.flow!.error : undefined)} />}
          </>
        )}
        {deposit && st === 'completed' && (
          <>
            {moveFlow && <Flow steps={m.flow!.steps} plan={[STEP.moveIn, STEP.wait, STEP.add, STEP.wait]} error={m.flow!.error} />}
            {moved && <Note tone="ok" title={`${amountText(t?.amount_out)} is in your private balance`}>From your bank, through {NAME}. <TxLink tx={t?.stellar_transaction_id} /></Note>}
            {!m.on && <Note tone="info" title="Turn on private payments to move it in">The USDC is in this account as public money until then.</Note>}
            {m.on && !moved && !moveFlow && autoMoved.current && <Note tone="info" title="It is in this account as public money" action={<Btn sm kind="pri" onClick={() => void m.moveIn().then((ok) => ok && setMoved(true))}>Move it in</Btn>}>Move it into your private balance when you are ready.</Note>}
          </>
        )}
        {!deposit && (paid || (st && st !== 'pending_user_transfer_start' && st !== 'incomplete')) && st !== 'completed' && !finished && (
          <Note tone="info" title={statusWords(t!, NAME)}>You can close this window. The transfer carries on, and it stays listed under Bank transfers.{paid && paid !== 'sent' && <> <TxLink tx={paid} /></>}</Note>
        )}
        {!deposit && st === 'completed' && <Note tone="ok" title={`${amountText(t?.amount_in)} was paid out`}>{NAME} has paid your bank. <TxLink tx={t?.stellar_transaction_id} /></Note>}
        {finished && st !== 'completed' && <Note tone="bad" title={statusWords(t!, NAME)}>{t?.message && st !== 'error' ? t.message : 'Nothing more will happen with this transfer.'}{t?.more_info_url && <> <Lnk href={t.more_info_url}>See it on {NAME}’s page</Lnk></>}</Note>}
        <ErrorNote error={follow} />
      </>
    );
  }

  const busy = begin.busy || bankFlow && m.busy || moveFlow && m.busy;
  let footer;
  if (busy) footer = undefined;
  else if (!started) footer = <><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" icon={storedToken(m.account.address) ? undefined : 'finger'} disabled={limits?.enabled === false} onClick={() => begin.run()}>{begin.error ? 'Try again' : 'Continue'}</Btn></>;
  else if (started.url && (st === 'incomplete' || !t) && !opened) footer = <><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" icon="out" onClick={openForm}>Open {NAME}’s form</Btn></>;
  else if (!deposit && st === 'pending_user_transfer_start' && !paid && !waiting) footer = <><Btn onClick={onClose}>Later</Btn><Btn kind="pri" icon="finger" disabled={spend === null || short || overLimit} onClick={() => payAction.run()}>{payAction.error ? 'Try again' : `Send ${amountText(t?.amount_in)}`}</Btn></>;
  else footer = <Btn kind={finished || moved ? 'pri' : 'sec'} onClick={onClose}>{finished || moved ? 'Done' : 'Close'}</Btn>;

  return <Dialog side title={title} sub={`Through ${NAME}`} onClose={onClose} busy={busy} footer={footer}>{body}</Dialog>;
}

/** Recent bank transfers, once this account has signed in to the anchor on this device. */
export function BankTransfers({ m, onResume }: { m: Money; onResume: (id: string) => void }) {
  const token = bankAnchor ? storedToken(m.account.address) : null;
  const q = useQuery({
    queryKey: ['anchor-transfers', m.account.address, token],
    queryFn: async () => (await anchorClient()).transactions(token!),
    enabled: Boolean(token),
    refetchInterval: (query) => (query.state.data?.some((t) => !isFinal(t) && t.status !== 'incomplete') ? 10_000 : false),
  });
  const list = (q.data ?? []).filter((t) => t.status !== 'incomplete');
  // A withdrawal whose payment already waits for another officer's approval.
  const requests = useRequests(m.account.org_id ?? '', Boolean(m.account.org_id) && list.length > 0);
  const approving = new Set((requests.data?.approvals ?? []).filter((r) => r.status === 'waiting' || r.status === 'sending').flatMap((r) => r.items.map((i) => i.anchor?.id)));
  if (!token || !list.length) return null;
  return (
    <Sec title="Bank transfers" sub={`Through ${NAME}. The amounts are public, as with any deposit or withdrawal.`}>
      <Table
        cols={['What', 'Where it stands', 'When', 'n:Amount']}
        rows={list.map((t) => {
          const waiting = t.kind === 'withdrawal' && t.status === 'pending_user_transfer_start' && !approving.has(t.id);
          return {
            key: t.id,
            cells: [
              <b>{t.kind === 'deposit' ? 'From a bank' : 'To a bank'}</b>,
              <>{t.status === 'completed' ? <Tag tone="ok">Done</Tag> : isFinal(t) ? <Tag tone="bad">Stopped</Tag> : <Tag tone={waiting ? 'warn' : 'info'}>In progress</Tag>} {approving.has(t.id) ? 'Waiting for another officer to approve the payment.' : statusWords(t, NAME)}{waiting && <> <Btn sm kind="pri" disabled={m.busy} onClick={() => onResume(t.id)}>Send it</Btn></>}</>,
              t.started_at ? dateTime(t.started_at) : '',
              t.kind === 'deposit' ? amountText(t.amount_out ?? t.amount_in) : amountText(t.amount_in),
            ],
          };
        })}
      />
    </Sec>
  );
}
