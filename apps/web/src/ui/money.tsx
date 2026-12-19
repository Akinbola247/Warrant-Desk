/** The money screens, shared by a person's own account and an organization's. */
import { useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { chain } from '../lib/client';
import { dateTime, parseUsdc, usdc, usdcInput, usdcPlain } from '../lib/format';
import { useMonth, useTiers } from '../lib/limits';
import type { FlowKey, Money, Paid } from '../lib/money';
import { useNames } from '../lib/names';
import { MOVE_IN_PLAN, SEND_PLAN, STEP, TURN_ON_PLAN, WITHDRAW_PLAN, payeeProblem } from '../lib/wallet';
import { Addr, AddrFull, Btn, Checks, Dialog, Empty, ErrorNote, Flow, KV, Lnk, Loading, Note, Options, Sec, Table, Tag, Term, TextField, TxLink, onSubmit, useAction } from './kit';
import { bankAnchor } from '../lib/anchor';
import { BankDialog } from './bank';

/** `bankout:<id>` reopens a bank withdrawal the anchor is waiting to be paid for. */
export type MoneyDialog = 'send' | 'withdraw' | 'add' | 'part' | 'turnon' | 'bankin' | 'bankout' | `bankout:${string}` | null;

const PLANS: Partial<Record<FlowKey, string[]>> = { turnon: TURN_ON_PLAN, movein: MOVE_IN_PLAN, merge: [STEP.add, STEP.wait] };

/** What one action is doing, shown beside the button that started it. */
export function MoneyFlow({ m, k, plan }: { m: Money; k: FlowKey; plan?: string[] }) {
  if (m.flow?.key !== k) return null;
  return <Flow steps={m.flow.steps} plan={plan ?? PLANS[k]} error={m.flow.error} />;
}

const Dots = ({ n = 6 }: { n?: number }) => <span className="dots" aria-label="Hidden">{'•'.repeat(n)}</span>;

/** Why nothing can be done from here, and who can change it. */
export function HoldNote({ m }: { m: Money }) {
  switch (m.hold) {
    case 'creating': return <Note tone="info" title="Your account is being created">This usually takes under a minute. You can look around while you wait.</Note>;
    case 'failed': return <Note tone="warn" title="Your account could not be created yet">We keep trying on our own. If it is not ready in an hour, reply to any Warrant Desk email.</Note>;
    case 'blocked': return <Note tone="bad" title="This account is blocked" action={<Btn sm to="/public/deny-list">See the public entry</Btn>}>Reason published by Warrant Desk: “{m.denial!.reason}” You can see the balance, but nothing can be sent, received or withdrawn. Reply to any Warrant Desk email if you think this is a mistake.</Note>;
    case 'council': return <Note tone="info" title="Private payments open soon" action={<Btn sm to="/public/council">See the custodians</Btn>}>Three custodians must be in place first. Then you can turn on payments here.</Note>;
    default: return null;
  }
}

/** `waiting`: a payment from the account waits for approval, and nothing else may change the balance meanwhile. */
export function MoneyPanel({ m, show, verified, verifyTo, canVerify = true, waiting = false }: { m: Money; show: (d: MoneyDialog) => void; verified: boolean; verifyTo: string; canVerify?: boolean; waiting?: boolean }) {
  const { wallet, pub } = m;
  const month = useMonth(m.account.address).data;
  const tiers = useTiers();
  const stopped = m.hold !== null || m.busy || waiting;
  const addBtn = m.hold !== 'blocked' && <Btn icon="plus" tour="add" onClick={() => show('add')}>Add money</Btn>;
  const arrived = wallet?.state.receive.v ?? 0n;
  const width = (v: bigint) => (month?.limit ? `${Math.min(100, Number((v * 100n) / month.limit))}%` : '0%');
  return (
    <section className="money">
      <div className="bal" data-tour="balance">
        <p className="lab"><Term k="private">Available to send</Term></p>
        {wallet ? (
          <>
            <p className="big">{usdcPlain(wallet.state.spend.v)} <small>USDC</small></p>
            {!wallet.inSync && <p className="fine">Catching up with the latest transactions…</p>}
            {waiting && <p className="fine">A payment from this account is waiting for approval. Sending, withdrawing and moving money in carry on once it is approved or cancelled.</p>}
            <div className="acts" data-tour="actions">
              <Btn kind="pri" icon="out" first="send" disabled={stopped || !m.on} onClick={() => show('send')}>Send</Btn>
              {addBtn}
              <Btn icon="up" first="withdraw" disabled={stopped || !m.on} onClick={() => show('withdraw')}>Withdraw</Btn>
            </div>
            {m.on === false && !m.hold && <p className="fine"><Lnk onClick={() => show('turnon')}>Turn on private payments</Lnk> to send, withdraw and be paid.</p>}
          </>
        ) : (
          <>
            <p className="big"><Dots /></p>
            {m.canSign ? (
              m.opening ? <p className="fine" role="status">Opening your balance…</p> : (
                <>
                  <p className="fine">Hidden until you use your passkey. Nobody else can see it.</p>
                  <div className="acts unl">
                    <Btn kind="pri" icon="eye" tour="unlock" busy={m.flow?.key === 'unlock' && m.busy} disabled={m.busy || m.hold === 'creating' || m.hold === 'failed'} onClick={m.unlock}>Show balance</Btn>
                    {addBtn}
                  </div>
                  <MoneyFlow m={m} k="unlock" />
                  {!m.hold && <p className="fine">Then you can send and withdraw.</p>}
                </>
              )
            ) : <p className="fine">Only people with signing access can see the balance.</p>}
          </>
        )}
        {m.loadError != null && <><ErrorNote error={m.loadError} /><div className="acts"><Btn sm onClick={m.reload}>Try again</Btn></div></>}
      </div>
      <div className="side">
        {arrived > 0n && (
          <>
            <div className="pend" data-tour="arrived">
              <div><b>{usdc(arrived)} <Term k="arrived">just arrived</Term></b><span>Yours already. Add it to your balance to spend it.</span></div>
              <Btn sm first="merge" disabled={stopped} onClick={m.add}>Add to balance</Btn>
            </div>
            <MoneyFlow m={m} k="merge" />
          </>
        )}
        {pub !== null && pub > 0n && (
          <div className="pend">
            <div><b>{usdc(pub)} of <Term k="public">public money</Term></b><span>{waiting ? 'Kept here while a payment waits for approval.' : 'It came in from outside. Anyone can see this amount until you move it in.'}{!wallet && m.canSign && !m.hold && !waiting && ' Show your balance first.'}</span></div>
            {m.canSign && m.hold !== 'blocked' && (
              m.on === false ? <Btn sm disabled={stopped} onClick={() => show('turnon')}>Turn on payments</Btn>
                : <div className="acts"><Btn sm first="movein" disabled={stopped || !wallet || !m.on} onClick={() => m.moveIn()}>Move it in</Btn><Btn sm disabled={stopped || !wallet || !m.on} onClick={() => show('part')}>Move part</Btn></div>
            )}
          </div>
        )}
        <MoneyFlow m={m} k="movein" />
        {month && (
          <div className="lim">
            <b>Moving money in and out this month</b>
            {([['In', month.in], ['Out', month.out]] as const).map(([l, v]) => (
              <div className={`meter${month.limit === null ? ' open' : ''}`} key={l}>
                <span>{l}</span>{month.limit !== null && <i><em style={{ width: width(v) }} /></i>}<span>{usdcPlain(v)}{month.limit !== null && ` of ${usdcPlain(month.limit)}`}</span>
              </div>
            ))}
            <p>
              {month.limit === null ? 'There is no monthly limit on this account.' : 'Private payments are not counted.'}
              {month.limit !== null && !verified && (canVerify
                ? <> <Lnk to={verifyTo}>Verify</Lnk> to {tiers.verified ? `raise the limit to ${tiers.verified} USDC each way` : 'remove the limit'}.</>
                : ' The limit goes away once the business is verified.')}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

const KIND: Record<string, string> = { registered: 'Payments turned on', deposited: 'Moved in', made_spendable: 'Added to balance', received: 'Received', sent: 'Sent', withdrew: 'Withdrew' };

export function Activity({ m, show, children }: { m: Money; show: (d: MoneyDialog) => void; children?: string }) {
  const names = useNames();
  const [all, setAll] = useState(false);
  const w = m.wallet;
  const lines = w?.history ?? [];
  const body = !w ? (
    <Empty icon="lock" title={m.opening ? 'Opening your activity…' : m.canSign ? 'Your activity is private' : 'Activity is private'}>
      {m.canSign ? 'It appears here once you show your balance. Nobody else can see the amounts.' : 'Only people with signing access can see payments and their amounts.'}
    </Empty>
  ) : !lines.length ? (
    <Empty icon="swap" title="No payments yet" action={m.hold !== 'blocked' && <Btn onClick={() => show('add')}>Add money</Btn>}>{children ?? 'Payments you send and receive will be listed here. Only you can see the amounts.'}</Empty>
  ) : (
    <>
      <Table
        cols={['What', 'Details', 'When', 'n:Amount']}
        rows={(all ? lines : lines.slice(0, 20)).map((h) => {
          const other = h.counterparty && (names.get(h.counterparty) ?? <Addr id={h.counterparty} />);
          const detail = h.kind === 'received' ? <>From {other ?? 'another account'}</> : h.kind === 'sent' ? <>To {other ?? 'another account'}</>
            : h.kind === 'withdrew' ? <>{other && <>To {other}. </>}Amount is public</> : h.kind === 'deposited' ? 'From outside. Amount is public' : h.kind === 'made_spendable' ? 'Money that had arrived' : 'Others can now pay this account';
          const sign = h.kind === 'received' || h.kind === 'deposited' ? '+' : h.kind === 'sent' || h.kind === 'withdrew' ? '−' : '';
          return { key: h.id, cells: [<b>{KIND[h.kind] ?? h.kind}</b>, <>{detail}. <TxLink tx={h.tx} /></>, dateTime(h.at), h.amount === undefined ? '' : <span className={sign === '+' ? 'pos' : ''}>{sign}{usdcPlain(h.amount)}</span>] };
        })}
      />
      {!all && lines.length > 20 && <div className="acts"><Btn onClick={() => setAll(true)}>Show all {lines.length}</Btn></div>}
    </>
  );
  return <Sec title="Activity" tour="activity">{body}</Sec>;
}

// ---------------------------------------------------------------- dialogs

function TurnOn({ m, onClose }: { m: Money; onClose: () => void }) {
  const test = chain.network === 'testnet';
  const started = m.flow?.key === 'turnon';
  const go = async () => { if (await m.turnOn()) onClose(); };
  return (
    <Dialog
      title="Turn on private payments" sub="You do this once." onClose={onClose} busy={started && m.busy}
      footer={started && m.busy ? undefined : <><Btn onClick={onClose}>Not now</Btn><Btn kind="pri" icon="finger" disabled={m.busy || Boolean(m.hold)} onClick={go}>{started ? 'Try again' : 'Turn on'}</Btn></>}
    >
      {started ? <><MoneyFlow m={m} k="turnon" />{m.busy && <p className="fine">Keep this page open. It can take a minute or two.</p>}</> : (
        <>
          <Checks items={[
            ['ok', 'People can pay you privately', 'It publishes a code that others use to encrypt payments to you. The code does not reveal anything.'],
            test && ['ok', 'You get 10 test USDC', 'Play money, so you can try sending straight away.'],
            ['ok', test ? 'Your device will ask three times' : 'Your device will ask for your passkey', test ? 'Once to turn payments on, once to move the test USDC in, once to add it to your balance.' : 'Once to turn payments on. If USDC has already arrived, twice more to move it in.'],
          ]} />
          <p className="fine">If you skip this, nobody can pay you privately yet. You can turn it on later from here.</p>
        </>
      )}
    </Dialog>
  );
}

function amountIn(v: string): bigint | undefined {
  try {
    const n = parseUsdc(v);
    return n > 0n ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Moving only some of the public money in. */
function MovePart({ m, onClose }: { m: Money; onClose: () => void }) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const pub = m.pub ?? 0n;
  const started = m.flow?.key === 'movein';
  const go = async () => {
    const v = amountIn(amount);
    if (!v) return setError('Enter an amount above zero.');
    if (v > pub) return setError(`There is ${usdc(pub)} to move.`);
    if (await m.moveIn(v)) onClose();
  };
  return (
    <Dialog title="Move part of it in" sub="The rest stays public in this account." onClose={onClose} busy={m.busy}
      footer={m.busy ? undefined : <><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" icon="finger" submit="part">Move it in</Btn></>}>
      <form id="part" onSubmit={onSubmit(go)}>
        <TextField label="Amount" mode="decimal" unit="USDC" placeholder="0.00" help={`Public money in this account: ${usdc(pub)}`} value={amount} onChange={(v) => { setAmount(v); setError(''); }} error={error} disabled={m.busy} />
      </form>
      {started && <MoneyFlow m={m} k="movein" />}
    </Dialog>
  );
}

function SeeWho({ out }: { out: boolean }) {
  const rows = out
    ? [['You', 'Everything'], ['The public', 'The amount, and both addresses']]
    : [['You and the person you pay', 'Yes'], ['The public', 'No. They see both addresses and the time'], ['Warrant Desk', 'No'], ['An authority', 'Only with an approved warrant for this period']];
  return <table className="who"><thead><tr><th>Who</th><th>{out ? 'What they see' : 'Can see the amount?'}</th></tr></thead><tbody>{rows.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody></table>;
}

const isAddress = (v: string) => StrKey.isValidContract(v) || StrKey.isValidEd25519PublicKey(v);

/** Sending and withdrawing: fill in, review, done. */
function Pay({ m, out, onClose, onBank }: { m: Money; out: boolean; onClose: () => void; onBank?: () => void }) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<{ to?: string; amount?: string }>({});
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [done, setDone] = useState<Paid | null>(null);
  const month = useMonth(m.account.address).data;
  const balance = m.wallet?.state.spend.v ?? 0n;
  const arrived = m.wallet?.state.receive.v ?? 0n;
  const left = out && month?.limit != null ? (month.limit > month.out ? month.limit - month.out : 0n) : null;
  const most = left !== null && left < balance ? left : balance;
  const payee = to.trim();
  const value = amountIn(amount);

  const review = useAction(async () => {
    const e: typeof problem = {};
    if (!payee) e.to = out ? 'Enter the address to withdraw to.' : 'Enter the address you want to pay.';
    else if (!isAddress(payee)) e.to = 'This is not a complete address. It should be 56 characters and start with C or G. Copy it again.';
    else if (!out && payee === m.account.address) e.to = 'This is your own account.';
    else if (out && payee === m.account.deposit_g) e.to = 'This is your own deposit address, so the money would come straight back. Use an address in another wallet.';
    if (!value) e.amount = 'Enter an amount above zero, like 12.50.';
    else if (value > balance) e.amount = `That is more than you have available (${usdc(balance)}).${arrived > 0n ? ' You have money that just arrived. Add it to your balance first.' : ''}`;
    else if (left !== null && value > left) e.amount = `You can withdraw ${usdc(left)} more this month.`;
    if (!e.to) {
      const why = await payeeProblem(payee, out);
      if (why) e.to = !out && payee.startsWith('G') ? `${why} If this is an ordinary Stellar address, use Withdraw instead. The amount will then be public.` : why;
    }
    setProblem(e);
    if (!e.to && !e.amount) {
      m.clear();
      setStep('review');
    }
  });
  const pay = async () => {
    const r = await m.pay(payee, value!, out);
    if (r) setDone(r);
  };
  const paying = m.flow?.key === 'pay';
  const footer = done ? <Btn kind="pri" onClick={onClose}>Done</Btn> : m.busy ? undefined
    : step === 'review' ? <><Btn onClick={() => setStep('form')}>Back</Btn><Btn kind="pri" icon="finger" onClick={pay}>{paying ? 'Try again' : out ? 'Withdraw now' : 'Send now'}</Btn></>
      : <><Btn onClick={onClose}>Cancel</Btn><Btn kind="pri" submit="pay" busy={review.busy}>{review.busy ? 'Checking…' : 'Review'}</Btn></>;

  return (
    <Dialog
      side onClose={onClose} busy={m.busy} footer={footer}
      title={done?.waiting ? 'Waiting for approval' : done ? (out ? 'Withdrawn' : 'Payment sent') : out ? 'Withdraw' : 'Send a private payment'}
      sub={done ? undefined : out ? 'Move USDC out to an ordinary Stellar address.' : 'Only you and the person you pay will see the amount.'}
    >
      {done?.waiting ? (
        <>
          <Note tone="info" title={`${usdc(value!)} to ${payee.slice(0, 5)}…${payee.slice(-4)} waits for approval`}>{done.waiting.message} Nothing has left the account yet. Once approved, Warrant Desk sends it straight away.</Note>
          <p className="fine">It is listed under Waiting for approval on this page. Other payments from this account wait until it is approved or cancelled.</p>
        </>
      ) : done ? (
        <>
          <Note tone="ok" title={out ? `${usdc(value!)} has left your private balance` : `${usdc(value!)} was sent`}>To <Addr id={payee} />. {out ? 'The amount is now public.' : 'They will see it as “just arrived”.'}</Note>
          <KV rows={[['New balance', usdc(done.balance)], ['Proof', <TxLink tx={done.tx} />]]} />
        </>
      ) : step === 'review' ? (
        <>
          <KV rows={[['Amount', <b>{usdc(value!)}</b>], ['To', <code>{payee}</code>], !paying && ['Left after', usdc(balance - value!)], ['Fee', 'None. Warrant Desk pays it']]} />
          {paying ? <MoneyFlow m={m} k="pay" plan={out ? WITHDRAW_PLAN : SEND_PLAN} /> : (
            <>
              <h3>Who sees what</h3>
              <SeeWho out={out} />
              <Note tone="warn" title={out ? 'A withdrawal cannot be reversed' : 'A payment cannot be reversed'}>Check the address. If it is wrong, only the person who receives it can send it back.</Note>
            </>
          )}
        </>
      ) : (
        <form id="pay" onSubmit={onSubmit(() => review.run())}>
          {out && onBank && <Note tone="info" title="Sending to a bank account?" action={<Btn sm onClick={onBank}>To a bank</Btn>}>{bankAnchor!.name} pays it out to your bank.</Note>}
          <TextField
            label={out ? 'Withdraw to' : 'Pay to'} mono placeholder={out ? 'G… or C…' : 'C…'} value={to} onChange={(v) => { setTo(v); setProblem((p) => ({ ...p, to: undefined })); }} error={problem.to}
            help={out ? 'A Stellar address that accepts USDC, in a wallet you control.' : 'The other person finds their address under Add money on their Home page.'}
          />
          <TextField label="Amount" mode="decimal" unit="USDC" placeholder="0.00" value={amount} onChange={(v) => { setAmount(v); setProblem((p) => ({ ...p, amount: undefined })); }} error={problem.amount} />
          <p className="fine">Available: {usdc(balance)}. {most > 0n && <Lnk onClick={() => setAmount(usdcInput(most))}>{most < balance ? 'Use the most you can withdraw' : 'Use all of it'}</Lnk>}</p>
          {left !== null && <p className="fine">You can withdraw {usdc(left)} more this month.</p>}
          {out && (
            <>
              <Note tone="warn" title="Does the address come with a memo?">Some exchanges need a memo with every deposit. Withdrawals here cannot carry one, so the exchange may not credit you. Use your own wallet instead.</Note>
              <p className="fine"><Lnk onClick={() => setTo(m.account.address)}>Keep it in this account as public money</Lnk></p>
            </>
          )}
          <ErrorNote error={review.error} />
        </form>
      )}
    </Dialog>
  );
}

function AddMoney({ m, faucetTo, onClose, show }: { m: Money; faucetTo: string; onClose: () => void; show: (d: MoneyDialog) => void }) {
  const test = chain.network === 'testnet';
  const [from, setFrom] = useState<'out' | 'in' | 'test' | 'bank'>('out');
  const { deposit_g: depositTo, address } = m.account;
  return (
    <Dialog side title="Add money" sub="Where is it coming from?" onClose={onClose} footer={<Btn onClick={onClose}>Done</Btn>}>
      <Options
        label="Where the money comes from" value={from} onChange={setFrom}
        options={[
          ...(bankAnchor ? [['bank', 'A bank account', `Through ${bankAnchor.name}`] as ['bank', string, string]] : []),
          ['out', 'An exchange, employer or other wallet', 'Anyone paying you ordinary USDC'],
          ['in', 'Someone who uses Warrant Desk', 'The amount stays private'],
          ...(test ? [['test', 'Test USDC', '10 a day, for trying things out'] as ['test', string, string]] : []),
        ]}
      />
      {from === 'out' && (depositTo ? (
        <>
          <h3>Give them this address</h3>
          <AddrFull value={depositTo} what="deposit address" />
          <Checks items={[
            ['ok', 'Ordinary USDC on Stellar only', 'Other coins, or USDC on other networks, can be lost. No memo is needed.'],
            ['warn', 'The amount is public on arrival', 'It becomes private once it moves into your balance. Your device asks for your passkey when you next open this page.'],
          ]} />
        </>
      ) : <Note tone="info" title="Your deposit address is being prepared">This takes a minute or two after the account is created. Come back shortly.</Note>)}
      {from === 'in' && (m.on ? (
        <><h3>Give them this address</h3><AddrFull value={address} what="account address" /><p className="fine">They send it from their own Send button. You will get an email, without the amount in it.</p></>
      ) : (
        <Note tone="info" title="Turn on private payments first" action={m.canSign && !m.hold && <Btn sm kind="pri" onClick={() => show('turnon')}>Turn on</Btn>}>Until then nobody can pay this account privately.</Note>
      ))}
      {from === 'bank' && (m.canSign && !m.hold ? (
        <><p>{bankAnchor!.name} takes the money from your bank and sends it here as USDC. It then moves into your private balance.</p><div className="acts"><Btn kind="pri" onClick={() => show('bankin')}>Continue</Btn></div></>
      ) : <Note tone="info" title="Only people who can sign for this account can do this">{m.hold === 'blocked' ? 'This account is blocked.' : 'Ask someone with signing access.'}</Note>)}
      {from === 'test' && <><p>Adds 10.00 test USDC to this account, once a day. <Term k="test">It has no value</Term>.</p><div className="acts"><Btn to={faucetTo}>Open the test USDC page</Btn></div></>}
    </Dialog>
  );
}

export function MoneyDialogs({ m, open, show, faucetTo }: { m: Money; open: MoneyDialog; show: (d: MoneyDialog) => void; faucetTo: string }) {
  const close = () => { m.clear(); show(null); };
  switch (open) {
    case 'send': return <Pay key="send" m={m} out={false} onClose={close} />;
    case 'withdraw': return <Pay key="withdraw" m={m} out onClose={close} onBank={bankAnchor ? () => show('bankout') : undefined} />;
    case 'bankin': return <BankDialog key="bankin" m={m} kind="deposit" onClose={close} />;
    case 'bankout': return <BankDialog key="bankout" m={m} kind="withdraw" onClose={close} />;
    case 'add': return <AddMoney m={m} faucetTo={faucetTo} onClose={close} show={show} />;
    case 'part': return <MovePart m={m} onClose={close} />;
    case 'turnon': return <TurnOn m={m} onClose={close} />;
    default:
      if (open?.startsWith('bankout:')) return <BankDialog key={open} m={m} kind="withdraw" resume={open.slice(8)} onClose={close} />;
      return null;
  }
}

/** A quiet line for an account whose balance is not known yet. */
export const MoneyLoading = () => <Loading lines={6} big />;
export const AccountState = ({ status }: { status: string }) => <Tag tone={status === 'deployed' ? 'ok' : status === 'pending' ? 'info' : 'warn'}>{status === 'deployed' ? 'Ready' : status === 'pending' ? 'Being created' : 'Not created yet'}</Tag>;
