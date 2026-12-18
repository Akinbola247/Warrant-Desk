import { type ReactNode, useRef, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { read } from '@warrant-desk/chain';
import { api, chain } from '../../lib/client';
import { theCountry } from '../../lib/countries';
import { REFUSAL_REASONS } from '../../lib/describe';
import { isoDay, plural, sha256Hex, short, unixDate } from '../../lib/format';
import { type Refusal, useCouncil } from '../../lib/queries';
import { fileWarrant } from '../../lib/registry';
import { list, sendOrder, unsendable, useDocuments } from '../../lib/documents';
import { useOrgContext } from '../../lib/useOrg';
import { useAllowed, useApproval } from '../../ui/approval';
import { FileInput, OrderReaders } from '../../ui/documents';
import { Btn, Checks, ErrorNote, Head, Icon, KV, Loading, Note, Options, Sec, Term, TextField, Track, onSubmit, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL, Paper } from '../../ui/warrant';

const STEPS = ['Account', 'Dates', 'Legal document', 'Telling the holder', 'Review'];
const day = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000);
const shown = (iso: string) => (iso ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`)) : '');

/** What to do about each reason the network gives. */
const ADVICE: Record<number, string> = {
  1: 'The custodians have to approve your authority first.',
  2: 'Filing again needs a new vote by the custodians.',
  3: 'Warrants can only be filed about verified accounts, because the country decides which rules apply.',
  4: 'An authority in that country would have to file.',
  5: 'Read the rules for the country to see which authorities may file there.',
  6: 'Check the two dates.',
  7: 'Ask for a shorter period.',
  8: 'Choose an earlier date for telling the holder.',
  12: 'Try again when all three are in place.',
};

export default function NewWarrant() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const council = useCouncil();
  const a = useApproval(ctx?.account?.address);
  const { rule, loading } = useAllowed(a.requester);
  const today = isoDay();
  const file = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState(0);
  const [bad, setBad] = useState<Record<string, string>>({});
  const [subject, setSubject] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [doc, setDoc] = useState<{ name: string; hash: string; bytes: Uint8Array; no?: string } | null>(null);
  const [reference, setReference] = useState('');
  const [later, setLater] = useState(false);
  const [days, setDays] = useState('30');
  const [filed, setFiled] = useState<number | null>(null);
  const [refused, setRefused] = useState<{ code?: number } | null>(null);
  /** The account has no verified country, so any approved authority may name it. */
  const [unverified, setUnverified] = useState(false);

  const country = a.requester?.country ?? '';
  const who = subject.trim();
  const count = from && to ? Math.round((day(to) - day(from)) / 86_400) + 1 : 0;
  const max = rule?.max_window_days ?? 0;
  const hold = rule?.max_embargo_days ?? 0;
  const wait = Number(days);
  const due = later && wait > 0 ? unixDate(Math.floor(Date.now() / 1000) + wait * 86_400) : '';

  /** Everything the network will check, checked here first, because a refusal is public. */
  const check = useAction(async () => {
    const e: Record<string, string> = {};
    if (step === 0) {
      if (!StrKey.isValidContract(who) && !StrKey.isValidEd25519PublicKey(who)) e.subject = 'Enter the complete address: 56 characters, starting with C or G.';
      else {
        // Not verified reads as nothing; a check that could not be made is left to the contract.
        const c = await read<string | null | undefined>(chain, chain.contracts.policy, 'country_of', { account: who }).catch(() => false as const);
        setUnverified(c === null || c === undefined);
        if (c && c !== country) e.subject = `This account was verified in ${theCountry(c)}. You can only file about accounts verified in ${theCountry(country)}.`;
      }
    } else if (step === 1) {
      if (!from || !to) e.dates = 'Choose both dates.';
      else if (count < 1) e.dates = 'The first date must come before the last date.';
      else if (to > today) e.dates = 'The last date cannot be in the future.';
      else if (count > max) e.dates = `That is ${count} days. Your authority can ask for at most ${max}.`;
    } else if (step === 2) {
      if (!doc) e.doc = 'Choose the signed legal document.';
      if (reference.trim().length < 2) e.reference = 'Enter a reference of at least 2 characters.';
    } else if (step === 3 && later && !(Number.isInteger(wait) && wait >= 1 && wait <= hold)) e.days = `Enter between 1 and ${hold} days.`;
    setBad(e);
    if (!Object.keys(e).length) setStep(step + 1);
  });

  /** After filing: encrypts the signed order for the custodians. The warrant stands whatever happens here. */
  const send = useAction(async () => {
    await sendOrder(ctx!.org.id, doc!.name, doc!.bytes);
    qc.setQueryData(['documents', 'order', ctx!.org.id, doc!.hash], await list({ kind: 'order', orgId: ctx!.org.id, fingerprint: doc!.hash }));
  });
  const sent = useDocuments({ kind: 'order', orgId: ctx?.org.id, fingerprint: doc?.hash }, filed !== null).data?.[0];

  const submit = useAction(async () => {
    setRefused(null);
    const now = Math.floor(Date.now() / 1000);
    const r = await fileWarrant(ctx!.account!, {
      subject: who, sealed: later, from: day(from), to: Math.min(day(to) + 86_400, now - 60), embargoDays: later ? wait : 0, docHashHex: doc!.hash, reference: reference.trim(),
    });
    await qc.invalidateQueries({ queryKey: ['warrants'] });
    if (r.filed !== undefined) {
      setFiled(r.filed);
      if (!doc!.no) void send.run();
      return;
    }
    // The reason is on the public record, a few seconds after the refusal itself.
    for (let i = 0; i < 5; i++) {
      const list = await api<{ refusals: Refusal[] }>('/public/refusals').catch(() => undefined);
      if (list) qc.setQueryData(['refusals'], list);
      const code = list?.refusals.find((x) => !x.byNode && x.id === r.refused)?.code;
      if (code) return setRefused({ code });
      await new Promise((res) => setTimeout(res, 2000));
    }
    setRefused({});
  });

  if (!ctx) return <NotFound />;
  const base = `/org/${ctx.org.id}`;
  const back: [string, string] = ['Warrants', `${base}/warrants`];

  if (a.loading || council.isPending || (a.requester && loading)) return <><Head title="File a warrant" back={back} /><Loading lines={6} /></>;

  const stop: [string, string, ReactNode?] | null = !ctx.account ? ['Create the authority’s account first', 'Custodians approve that account. Then it can file.', <Btn sm kind="pri" to={base}>Open Organization</Btn>]
    : !a.requester ? ['Your authority is not approved to file yet', 'Custodians vote on every authority. The Warrants page shows where that stands.', <Btn sm to={back[1]}>See where it stands</Btn>]
      : a.requester.status !== 'active' ? ['Your authority can’t file right now', 'It is suspended. The reason is on the public record. Filing again needs a new vote by the custodians.', <Btn sm to={back[1]}>Back to warrants</Btn>]
        : !ctx.canSign ? ['You can look, but not file', 'You need signing access. The person who created the authority’s account can give it to you.', <Btn sm to={`${base}?tab=signing`}>See who can sign</Btn>]
          : council.data?.phase === 'forming' ? ['Warrants cannot be decided yet', 'Three custodians must be in place first.', <Btn sm to="/public/council">See the custodians</Btn>]
            : !rule ? [`There are no rules for ${theCountry(country)} yet`, 'Until the custodians agree on them, every filing would be turned away in public.', <Btn sm to="/public/rules">See the rules</Btn>] : null;
  if (stop && filed === null) return <><Head title="File a warrant" back={back} /><Note tone="warn" title={stop[0]} action={stop[2]}>{stop[1]}</Note></>;

  if (filed !== null) {
    return (
      <>
        <Head title={`Warrant #${filed} is filed`} sub="It is on the public record now. The custodians are being emailed." back={back} />
        <Track steps={[{ title: 'Filed', detail: 'Just now', state: 'done' }, { title: 'Custodians decide', detail: 'Two of three must approve', state: 'now' }, { title: 'You open the records', detail: `Within ${plural(rule?.expiry_days ?? 0, 'day')} of approval`, state: 'todo' }]} />
        {sent ? <OrderReaders d={sent} />
          : send.busy ? <Note tone="info" title="Encrypting the signed order for the custodians">Keep this page open until it has been sent.</Note>
            : doc?.no ? <Note tone="warn" title="Send the signed order to the custodians yourself">{doc.no} They compare your copy with the fingerprint before they vote.</Note>
              : send.error ? <><Note tone="warn" title="The signed order was not sent" action={<Btn sm onClick={() => send.run()}>Try again</Btn>}>The warrant is filed. The custodians need the order before they can decide.</Note><ErrorNote error={send.error} /></> : null}
        <Checks items={[
          later ? ['warn', `Notice to the holder is due ${due}`, 'Keep a note of the account address: you need it to open the records. If you never open them, you have to tell the holder yourself from the warrant’s page.'] : ['ok', 'The holder is being told', 'They can see the warrant but not stop it.'],
          ['ok', 'Use this same passkey to open the records', 'Only the officer who filed can open them. We will email you when custodians approve or refuse.'],
        ]} />
        <div className="acts"><Btn kind="pri" to={`${back[1]}/${filed}`}>See the warrant</Btn><Btn to={back[1]}>Back to warrants</Btn></div>
      </>
    );
  }
  if (refused) {
    return (
      <>
        <Head title="The network turned this warrant away" back={back} />
        <Note tone="bad" title={refused.code ? REFUSAL_REASONS[refused.code] ?? `Reason code ${refused.code}` : 'The reason is on the public list of refusals'}>{(refused.code && ADVICE[refused.code]) || 'Change the warrant and try again.'}</Note>
        <p>This refusal is now on the public record, with your authority’s name and the reason. The account holder was not told.</p>
        <Sec title="Other reasons a filing can be turned away" sub="The form checks these before you sign. This page appears only if something changed in between.">
          <ul className="dots-l">{Object.entries(REFUSAL_REASONS).filter(([c]) => Number(c) !== refused.code).map(([c, t]) => <li key={c}>{t}</li>)}</ul>
        </Sec>
        <div className="acts"><Btn kind="pri" onClick={() => { setRefused(null); setStep(0); }}>Change the warrant</Btn><Btn to="/public/refusals">See the public refusals</Btn></div>
      </>
    );
  }

  const set = (fn: (v: string) => void, key: string) => (v: string) => { fn(v); setBad((b) => ({ ...b, [key]: '' })); };
  const kind = KIND_LABEL[a.requester!.kind];
  const pages = [
    () => (
      <>
        <h2>Whose records do you need?</h2>
        <TextField label="Account address" mono placeholder="C…" value={subject} onChange={set(setSubject, 'subject')} error={bad.subject} help={`One account per warrant. A verified account must be verified in ${theCountry(country)}. An account that is not verified has no country, so any approved authority may name it.`} />
      </>
    ),
    () => (
      <>
        <h2>Which dates?</h2>
        <p>Both days are included. Ask for no more than the legal document covers.</p>
        <div className="two">
          <TextField label="From" type="date" value={from} maxDate={to || today} onChange={set(setFrom, 'dates')} />
          <TextField label="To" type="date" value={to} maxDate={today} min={from || undefined} onChange={set(setTo, 'dates')} />
        </div>
        <div className="meter wide"><span>{plural(Math.max(0, count), 'day')}</span><i><em className={count > max ? 'over' : ''} style={{ width: `${Math.min(100, Math.max(0, (count / max) * 100))}%` }} /></i><span>{max} allowed</span></div>
        {bad.dates && <p className="fe" role="alert"><Icon name="alert" size={15} />{bad.dates}</p>}
      </>
    ),
    () => (
      <>
        <h2>What gives you the right to ask?</h2>
        <div className="pick">
          <Icon name={doc ? 'doc' : 'file'} size={22} />
          <div><b>{doc?.name ?? 'The signed order or notice'}</b><span>{doc ? <>Fingerprint <code title={doc.hash}>{short(doc.hash, 12, 8)}</code></> : <>Encrypted for the custodians when you file. Only its <Term k="print">fingerprint</Term> is published.</>}</span></div>
          <Btn sm onClick={() => file.current?.click()}>{doc ? 'Change' : 'Choose file'}</Btn>
          <FileInput label="Signed legal document" inputRef={file} onFile={async (f) => {
            setDoc({ ...f, hash: await sha256Hex(f.bytes), no: unsendable(f.bytes) });
            setBad((b) => ({ ...b, doc: '' }));
          }} />
        </div>
        {bad.doc && <p className="fe" role="alert"><Icon name="alert" size={15} />{bad.doc}</p>}
        <TextField label="Your reference" placeholder="For example TFS-2026-0201" max={64} value={reference} onChange={set(setReference, 'reference')} error={bad.reference} help="This is published. Do not include anyone’s name or personal details." />
        {doc?.no ? <Note tone="warn" title="You will have to send this file to the custodians yourself">{doc.no} You can still file with it, or choose another copy of the order.</Note>
          : <Note tone="info" title="Only you and the custodians can open it">It is encrypted on your device. Warrant Desk keeps the encrypted copy and cannot read it or see its name.</Note>}
      </>
    ),
    () => (
      <>
        <h2>When should the account holder be told?</h2>
        {hold ? (
          <Options
            label="When the holder is told" value={later ? 'later' : 'now'} onChange={(v) => setLater(v === 'later')}
            options={[['now', 'As soon as I file', 'The usual choice. The account address is public.'], ['later', 'Later, by a set date', `Only if telling them now would harm the inquiry. Up to ${hold} days for your authority.`]]}
          />
        ) : <Note tone="info" title="The holder is told as soon as you file">Your kind of authority may not delay this in {theCountry(country)}. The account address is public.</Note>}
        {later && (
          <>
            <TextField label="Tell them after" mode="numeric" unit="days" value={days} onChange={(v) => set(setDays, 'days')(v.replace(/\D/g, ''))} error={bad.days} />
            <p className="fine">{due && `That is ${due}. `}Until then the public sees the warrant, but not whose account it is.</p>
          </>
        )}
      </>
    ),
    () => (
      <>
        <h2>Check before you file</h2>
        <KV rows={[['Account', <><code>{who}</code>{unverified && <span className="under">Not verified, so it has no country on record</span>}</>], ['Dates', `${shown(from)} to ${shown(to)}, ${plural(count, 'day')}`], ['Document', <>{doc?.name}<span className="under">{doc?.no ? 'You send it to the custodians yourself' : 'Sent to the custodians, encrypted, when you file'}</span></>], ['Reference', reference.trim()], ['Holder is told', later ? `Due ${due}` : 'When you file']]} />
        <h3>What happens when you file</h3>
        <Checks items={[
          ['ok', 'The warrant appears on the public record at once', later ? 'With the account hidden.' : 'Including the account address.'],
          ['ok', 'Custodians are asked to decide', 'Two of three must approve.'],
          ['warn', 'A filing cannot be deleted', 'You can withdraw it before a decision, but the record stays.'],
        ]} />
        {submit.busy && <Note tone="info" title="Filing on the public record">Confirm with your passkey each time your device asks, at most twice. Then wait a few seconds for Stellar.</Note>}
        <ErrorNote error={submit.error} />
      </>
    ),
  ];
  const last = step === STEPS.length - 1;
  return (
    <>
      <Head title="File a warrant" back={back} />
      <ol className="mini" aria-label={`Step ${step + 1} of ${STEPS.length}`}>{STEPS.map((s, i) => <li key={s} className={i < step ? 'done' : i === step ? 'now' : ''}>{s}</li>)}</ol>
      <div className="split rev">
        <form className="q" onSubmit={onSubmit(() => !last && check.run())}>
          {pages[step]()}
          <ErrorNote error={check.error} />
          <div className="acts">
            {step > 0 && <Btn disabled={submit.busy} onClick={() => { setBad({}); submit.setError(null); setStep(step - 1); }}>Back</Btn>}
            {last ? <Btn key="file" kind="pri" icon="finger" first="file" busy={submit.busy} onClick={() => submit.run()}>{submit.busy ? 'Filing…' : 'File warrant'}</Btn> : <Btn key="next" kind="pri" submit busy={check.busy}>{check.busy ? 'Checking…' : 'Continue'}</Btn>}
          </div>
        </form>
        <div>
          <p className="fine">What the public and the custodians will read</p>
          <Paper
            authority={a.requester!.name} kind={kind} from={shown(from)} to={from ? shown(to) : ''} days={count > 0 ? count : undefined} reference={reference.trim()} docHash={doc?.hash}
            account={later ? <span className="hid"><Icon name="lock" size={15} />an account that is hidden for now</span> : <code>{who || '…'}</code>} told={later ? (due ? `Due ${due}` : '…') : 'When filed'}
          />
        </div>
      </div>
    </>
  );
}
