import { useEffect, useMemo, useRef, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { type AccountRow, askApproval, signCall, submitSigned } from '../../lib/client';
import { parseUsdc, plural, usdc, usdcInput, usdcPlain } from '../../lib/format';
import { useMoney } from '../../lib/money';
import { useOrg } from '../../lib/queries';
import { type OrgContext, useOrgContext } from '../../lib/useOrg';
import { STEP, buildSend, payeeProblem, settledAs } from '../../lib/wallet';
import { isOpenPayment, useRequests } from '../../lib/requests';
import { Requests } from '../../ui/requests';
import { Addr, AreaField, Btn, Dialog, Empty, ErrorNote, Failed, Head, Icon, Loading, Note, Table, Tag, TxLink, download, onSubmit, passkeyClosed, useAction } from '../../ui/kit';
import { HoldNote, MoneyDialogs, type MoneyDialog, MoneyFlow } from '../../ui/money';
import { NotFound } from '../../ui/shell';
import { CreateAccount } from './CreateAccount';

interface Line {
  n: number;
  to: string;
  amount: bigint | null;
  typed: string;
  reference: string;
  /** What is wrong with the line, and where. */
  badTo?: string;
  badAmount?: string;
  /** `waiting`: signed, and waiting with the rest of the list for another officer's approval. */
  status: 'ready' | 'paying' | 'paid' | 'failed' | 'waiting';
  tx?: string;
  error?: string;
}

/** One line of a spreadsheet saved as CSV: commas, semicolons or tabs, with quoted values. */
function cells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  return [...out, cur.trim()];
}

function parse(text: string, own: string): Line[] {
  return text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^"?address"?\s*[,;\t]/i.test(l))
    .map((l, i) => {
      const sep = l.includes('\t') ? '\t' : /^"?[A-Z0-9]*"?;/i.test(l) ? ';' : ',';
      const [to = '', typed = '', ...rest] = cells(l, sep);
      const line: Line = { n: i + 1, to, typed, amount: null, reference: rest.filter(Boolean).join(', ').slice(0, 64), status: 'ready' };
      if (!to) line.badTo = 'The address is missing.';
      else if (!StrKey.isValidContract(to) && !StrKey.isValidEd25519PublicKey(to)) line.badTo = to.length < 56 ? `${plural(56 - to.length, 'character')} short. Copy the address again.` : 'Not a Stellar address. Copy it again.';
      else if (to === own) line.badTo = 'This is the account you are paying from.';
      try {
        const v = parseUsdc(typed);
        if (v > 0n) line.amount = v;
        else line.badAmount = 'Must be above zero.';
      } catch {
        line.badAmount = typed ? 'Use digits and a point, like 1820.00.' : 'The amount is missing.';
      }
      return line;
    });
}

/** Checks every address against the network, a few at a time. */
async function checkPayees(lines: Line[]): Promise<Line[]> {
  const found = new Map<string, string | undefined>();
  const todo = [...new Set(lines.filter((l) => !l.badTo).map((l) => l.to))];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let to = todo.pop(); to; to = todo.pop()) found.set(to, await payeeProblem(to, false));
  }));
  return lines.map((l) => (l.badTo ? l : { ...l, badTo: found.get(l.to) }));
}

const csvCell = (v: string) => {
  // A spreadsheet would run a value that starts like a formula.
  const safe = /^[=+\-@\t]/.test(v) ? `'${v}` : v;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function Run({ ctx, account }: { ctx: OrgContext; account: AccountRow }) {
  const m = useMoney(account, ctx.canSign, { autoMove: false });
  const requests = useRequests(ctx.org.id);
  const blocked = requests.data?.approvals.find(isOpenPayment);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [open, show] = useState<MoneyDialog>(null);
  const [step, setStep] = useState('');
  const [started, setStarted] = useState(false);
  const [asked, setAsked] = useState(0);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const before = useRef<Set<string> | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useAction(async (raw: string) => {
    const parsed = parse(raw, account.address);
    if (!parsed.length) throw new Error('There are no payments in this list. Each line needs an address and an amount.');
    const checked = await checkPayees(parsed);
    before.current = null;
    setStarted(false);
    setLines(checked);
    setPasting(false);
  });

  const left = lines?.filter((l) => l.status !== 'paid' && l.status !== 'waiting') ?? [];
  const bad = lines?.filter((l) => l.badTo || l.badAmount) ?? [];
  const total = left.reduce((s, l) => s + (l.amount ?? 0n), 0n);
  const grand = lines?.reduce((s, l) => s + (l.amount ?? 0n), 0n) ?? 0n;
  const avail = m.wallet?.state.spend.v;
  const short = avail !== undefined && total > avail;
  const twice = lines ? lines.length - new Set(lines.map((l) => l.to)).size : 0;

  const run = useAction(async () => {
    stop.current = false;
    setStopping(false);
    setStarted(true);
    setStep('Getting ready');
    const out = lines!.map((l) => ({ ...l }));
    const put = () => setLines(out.map((l) => ({ ...l })));
    const fresh = async () => {
      const w = await m.refresh();
      if (!w) throw new Error('The latest payments are still settling. Try again in a minute. Nothing will be paid twice.');
      return w;
    };
    let w = await fresh();
    before.current ??= new Set(w.history.map((h) => h.id));
    // A payment whose answer was lost may have gone through. Never pay it again.
    const reconcile = () => {
      // Lines already paid account for their own entries in the history.
      const spoken = new Set([...before.current!, ...w.history.filter((h) => out.some((l) => l.tx === h.tx)).map((h) => h.id)]);
      for (const l of out) {
        if (l.status !== 'failed' && l.status !== 'paying') continue;
        const done = settledAs(w, spoken, l.to, l.amount!);
        if (!done) continue;
        spoken.add(done.id);
        Object.assign(l, { status: 'paid', tx: done.tx, error: undefined });
      }
    };
    reconcile();
    const need = out.filter((l) => l.status !== 'paid').reduce((s, l) => s + l.amount!, 0n);
    if (w.state.spend.v < need) throw new Error(`You need ${usdc(need)} and have ${usdc(w.state.spend.v)} available.`);
    for (const l of out) if (l.status !== 'paid') Object.assign(l, { status: 'ready', error: undefined });
    put();
    let state = w.state;
    // With two approvals on payments, every payment is signed now and the whole list waits as one request.
    const signed: { line: Line; call: Awaited<ReturnType<typeof signCall>> }[] = [];
    for (const l of out) {
      if (l.status === 'paid') continue;
      if (stop.current && !signed.length) break;
      l.status = 'paying';
      put();
      try {
        const built = await buildSend(account, state, l.to, l.amount!, m.groupKey!, setStep);
        setStep(STEP.confirm);
        const call = await signCall(account, built.call, undefined, signed.at(-1)?.call.prepared);
        state = built.next;
        if (call.approval) {
          signed.push({ line: l, call });
          l.status = 'waiting';
          put();
          continue;
        }
        const r = await submitSigned(call);
        Object.assign(l, { status: 'paid', tx: r.hash });
      } catch (e) {
        if (signed.length) {
          // Part of a list for approval: nothing is asked until every payment is signed.
          for (const x of out) if (x.status === 'waiting' || x.status === 'paying') Object.assign(x, { status: 'ready', error: undefined });
          put();
          setStep('');
          throw passkeyClosed(e) ? new Error('The passkey prompt was closed, so nothing was sent for approval. Start again when you are ready.') : e;
        }
        const closed = passkeyClosed(e);
        Object.assign(l, { status: 'failed', error: closed ? 'The passkey prompt was closed, so this was not sent.' : (e as Error).message });
        put();
        if (closed) break;
        w = await fresh();
        reconcile();
        state = w.state;
      }
      put();
    }
    if (signed.length) {
      setStep('Asking for approval');
      await askApproval(account.address, { kind: 'payroll', title: `Payroll: ${plural(signed.length, 'payment')}` }, signed.map((x) => x.call));
      setAsked(signed.length);
      await requests.refetch();
    }
    put();
    setStep('');
    await m.refresh();
  });

  useEffect(() => {
    if (!run.busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [run.busy]);

  const reset = () => { setLines(null); setText(''); setStarted(false); run.setError(null); load.setError(null); };
  const paid = lines?.filter((l) => l.status === 'paid').length ?? 0;
  const now = lines?.find((l) => l.status === 'paying');
  const save = () => download('payroll-results.csv', ['address,amount_usdc,reference,status,transaction', ...lines!.map((l) => [l.to, l.amount === null ? '' : usdcInput(l.amount), l.reference, l.status === 'paid' ? 'paid' : l.status === 'waiting' ? 'waiting for approval' : 'not paid', l.tx ?? ''].map(csvCell).join(','))].join('\n'));
  const balance = useMemo(() => (avail === undefined ? null : usdcPlain(avail - total)), [avail, total]);

  if (m.hold || m.on === false) {
    return m.hold ? <HoldNote m={m} /> : (
      <>
        <Empty icon="lock" title="Turn on private payments first" action={<Btn kind="pri" onClick={() => show('turnon')}>Turn on</Btn>}>The business does this once. Then it can pay people.</Empty>
        <MoneyDialogs m={m} open={open} show={show} faucetTo={`/org/${ctx.org.id}/faucet`} />
      </>
    );
  }

  if (!lines) {
    return (
      <>
        <div className="drop" data-tour="upload">
          <div>
            <Icon name="file" size={24} /><h3>Add your list</h3>
            <p>A spreadsheet saved as CSV with three columns: address, amount, reference.</p>
            <div className="acts">
              <Btn kind="pri" busy={load.busy} onClick={() => file.current?.click()}>{load.busy ? 'Checking…' : 'Choose a file'}</Btn>
              <Btn disabled={load.busy} onClick={() => { load.setError(null); setPasting(true); }}>Paste a list</Btn>
            </div>
            <input ref={file} type="file" accept=".csv,.txt,text/csv,text/plain" hidden aria-label="Payroll file" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) await load.run(await f.text()); }} />
          </div>
          <pre>{'address,amount,reference\nCB7K…4QX2,1640.00,Dec salary\nCDM2…9AFT,1820.00,Dec salary'}</pre>
        </div>
        {!pasting && <ErrorNote error={load.error} />}
        <p className="fine">Nothing is paid until you have checked the list and confirmed. References stay in this browser and in the results file.</p>
        {pasting && (
          <Dialog title="Paste a list" sub="One person per line: address, amount, reference." onClose={() => setPasting(false)} busy={load.busy} footer={<><Btn onClick={() => setPasting(false)} disabled={load.busy}>Cancel</Btn><Btn kind="pri" submit="paste" busy={load.busy} disabled={!text.trim()}>{load.busy ? 'Checking…' : 'Check the list'}</Btn></>}>
            <form id="paste" onSubmit={onSubmit(() => load.run(text))}><AreaField label="List" rows={7} value={text} onChange={setText} placeholder="C…,1640.00,Dec salary" /><ErrorNote error={load.error} /></form>
          </Dialog>
        )}
      </>
    );
  }

  const top = run.busy ? <Note tone="info" title={now ? `Paying ${now.n} of ${lines.length}` : 'Getting ready'}>{step && `${step}. `}Keep this page open. If you close it, payments already marked Paid stay paid.</Note>
    : asked > 0 ? <Note tone="info" title={`${plural(asked, 'payment')} ${asked === 1 ? 'waits' : 'wait'} for approval`}>Payments from this account need two people. Another officer approves the list with their passkey, on the business’s Money page, and then everyone is paid at once. Nothing has left the account yet.</Note>
    : blocked ? <Note tone="warn" title="A payment from this account is waiting for approval">Payroll can run once it is approved or cancelled: each payment is built from the balance as it will be then.</Note>
    : started && !left.length ? <Note tone="ok" title="Everyone has been paid">{plural(lines.length, 'payment')}, {usdc(grand)}. Each person has been told, without the amount.</Note>
      : started && paid + lines.filter((l) => l.status === 'failed').length > 0 ? <Note tone="warn" title={`${paid} of ${plural(lines.length, 'person', 'people')} paid`}>The other {left.length === 1 ? 'payment is' : 'payments are'} still in your balance: {usdc(total)}. Nobody already paid will be paid twice.</Note>
        : bad.length ? <Note tone="bad" title={`${bad.length} of ${plural(lines.length, 'line')} ${bad.length === 1 ? 'needs' : 'need'} fixing`} action={<Btn sm kind="pri" onClick={reset}>Add a corrected list</Btn>}>Correct them in your file and add it again. Nothing has been paid.</Note>
          : short ? <Note tone="warn" title="Not enough money for this list" action={<Btn sm onClick={() => show('add')}>Add money</Btn>}>You need {usdc(total)} and have {usdc(avail!)} available. Add {usdc(total - avail!)}, or remove some lines.</Note>
            : twice > 0 && <Note tone="warn" title="Someone is on this list more than once">That is fine if you meant it. Each line is paid separately.</Note>;
  const ready = !bad.length && left.length > 0 && !short && avail !== undefined && !blocked;

  return (
    <>
      {top}
      {(blocked || asked > 0) && <Requests orgId={ctx.org.id} account={account} m={m} kinds={['pay', 'withdraw', 'bank', 'payroll']} canSign={ctx.canSign} />}
      <Table
        cols={['Line', 'Pay to', 'Reference', 'Status', 'n:Amount']}
        rows={lines.map((l) => ({
          key: l.n,
          cells: [
            l.n,
            <>{l.to ? <Addr id={l.to} /> : ''}{l.badTo && <span className="fe">{l.badTo}</span>}{l.error && <span className="fe">{l.error}</span>}</>,
            l.reference,
            l.badTo ? <Tag tone="bad">Fix address</Tag> : l.badAmount ? <Tag tone="bad">Fix amount</Tag>
              : l.status === 'paid' ? <><Tag tone="ok">Paid</Tag> <TxLink tx={l.tx}>Proof</TxLink></> : l.status === 'waiting' ? <Tag tone="warn">Waiting for approval</Tag> : l.status === 'failed' ? <Tag tone="bad">Not paid</Tag> : l.status === 'paying' ? <Tag tone="info">Paying</Tag> : <Tag>{run.busy ? 'Waiting' : 'Ready'}</Tag>,
            l.amount === null ? <><span className="neg">{l.typed || 'Missing'}</span><span className="fe">{l.badAmount}</span></> : usdcPlain(l.amount),
          ],
        }))}
      />
      <ErrorNote error={run.error} />
      {run.busy ? <div className="acts"><Btn disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>{stopping ? 'Stopping after this payment' : 'Stop after this payment'}</Btn></div>
        : left.length ? (
          <div className="bar" data-tour="paybar">
            <dl>
              <div><dt>{started ? 'Still to pay' : 'People'}</dt><dd>{left.length}</dd></div>
              <div><dt>Total</dt><dd>{usdc(total)}</dd></div>
              <div><dt>Left after</dt><dd>{balance === null ? 'Show your balance first' : short ? <span className="neg">Not enough</span> : balance}</dd></div>
              <div><dt>Passkey confirmations</dt><dd>{left.length}, one per payment</dd></div>
            </dl>
            <div className="acts">
              {started ? <Btn icon="in" onClick={save}>Save the results</Btn> : <Btn onClick={reset}>Start again</Btn>}
              {avail === undefined ? <Btn kind="pri" icon="eye" busy={m.busy || m.opening} onClick={m.unlock}>Show balance</Btn>
                : <Btn kind="pri" icon="finger" first="payroll" disabled={!ready} onClick={() => run.run()}>{started ? `Pay the other ${left.length}` : `Pay ${plural(left.length, 'person', 'people')}`}</Btn>}
            </div>
          </div>
        ) : <div className="acts"><Btn icon="in" onClick={save}>Save the results</Btn><Btn onClick={reset}>New payroll</Btn></div>}
      <MoneyFlow m={m} k="unlock" />
      {started && !run.busy && left.length > 0 && <p className="fine"><button type="button" className="lnk" onClick={reset}>Start a new payroll instead</button></p>}
      <MoneyDialogs m={m} open={open} show={show} faucetTo={`/org/${ctx.org.id}/faucet`} />
    </>
  );
}

export default function Payroll() {
  const ctx = useOrgContext();
  const detail = useOrg(ctx?.org.id ?? '');
  if (!ctx) return <NotFound />;
  const base = `/org/${ctx.org.id}`;
  const live = ctx.account?.status === 'deployed';
  const status = detail.data?.verification.status;
  return (
    <>
      <Head title="Payroll" sub="Pay several people in one go. Each person sees only their own amount." />
      {detail.isPending ? <Loading lines={5} />
        : !detail.data ? <Failed what="Payroll could not be loaded" retry={() => detail.refetch()} />
          : !ctx.account ? <CreateAccount ctx={ctx} />
            : !live ? <Note tone="info" title="The account is being created">This usually takes under a minute.</Note>
              : !ctx.canSign ? <Empty icon="lock" title="You can’t run payroll for this business" action={<Btn to={`${base}?tab=signing`}>See who can</Btn>}>{ctx.org.role === 'member' ? 'Members can look but not pay. An owner or admin can change this.' : 'You need signing access first. The person who created the account gives it.'}</Empty>
                : <>
                  {status !== 'approved' && ctx.isAdmin && (
                    <Note tone="info" title="This business is not verified yet" action={<Btn sm to={`${base}?tab=verify`}>{status === 'pending' ? 'See where it stands' : 'Verify it'}</Btn>}>
                      Payroll works either way. Verifying only removes the monthly limit on moving money into and out of the business’s private balance.
                    </Note>
                  )}
                  <Run key={ctx.account.address} ctx={ctx} account={ctx.account} />
                </>}
    </>
  );
}
