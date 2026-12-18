import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { StrKey } from '@stellar/stellar-sdk';
import { api } from '../../lib/client';
import { OPEN, type Statement, collect, statementCsv } from '../../lib/disclosure';
import { date, dateTime, plural, sha256Hex, unixDate, unixDateTime, usdc, usdcPlain } from '../../lib/format';
import { askToBlock, useBlockRequests, withdrawBlockRequest } from '../../lib/blocks';
import { type Warrant, useCouncil, useDenyList, useWarrants } from '../../lib/queries';
import { revealSubject, withdrawWarrant } from '../../lib/registry';
import { useOrgContext } from '../../lib/useOrg';
import { ACCEPT, type Doc, addDocument, unsendable, useDocuments, useOrderRequests } from '../../lib/documents';
import { DocumentItem, FileInput } from '../../ui/documents';
import { AreaField, Addr, Await, Btn, Checks, Dialog, Empty, ErrorNote, Failed, Flow, Head, Icon, Loading, Note, Sec, Table, Term, TextField, TxLink, WarrantTag, download, onSubmit, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { Decisions, OnRecord, WarrantPaper, WarrantTrack } from '../../ui/warrant';

const KIND = { received: 'Received', sent: 'Sent', withdrawn: 'Withdrew' } as const;

function Records({ s }: { s: Statement }) {
  const sum = (inn: boolean) => s.lines.filter((l) => (l.kind === 'received') === inn).reduce((t, l) => t + l.amount, 0n);
  return (
    <Sec title="Records for this period" right={<Btn sm icon="in" onClick={() => download(`warrant-${s.warrant}-records.csv`, statementCsv(s))}>Save as CSV</Btn>}>
      {!s.lines.length ? <Empty icon="doc" title="No payments in this period">The account sent, received and withdrew nothing between these dates.</Empty> : (
        <>
          <p className="sumline"><b>{usdc(sum(true))}</b> received · <b>{usdc(sum(false))}</b> sent and withdrawn · <b>{plural(s.lines.length, 'payment')}</b></p>
          <Table
            cols={['When', 'What', 'Other account', 'Proof', 'n:Amount', 'n:Balance after']}
            rows={s.lines.map((l) => ({
              key: l.id,
              cells: [unixDateTime(l.at), KIND[l.kind], l.counterparty ? <Addr id={l.counterparty} /> : 'Left the private balance', <TxLink tx={l.tx} />, `${l.kind === 'received' ? '+' : '−'}${usdcPlain(l.amount)}`, l.balanceAfter === undefined ? <span className="fine-i">Not shown by this payment</span> : usdcPlain(l.balanceAfter)],
            }))}
            foot="Each amount was checked against the encrypted payment on Stellar. Records stay in this browser tab and are not sent to Warrant Desk."
          />
        </>
      )}
    </Sec>
  );
}

/** Custodians who asked for the order and cannot open it yet, with what answers them. */
function Asked({ w, d }: { w: Warrant; d: Doc | undefined }) {
  const requests = useOrderRequests(w.id, w.status === 'pending');
  const open = (requests.data ?? []).filter((r) => !r.answeredAt);
  if (w.status !== 'pending' || !open.length) return null;
  const who = [...new Set(open.map((r) => r.custodian))];
  const names = who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who.at(-1)}` : who[0];
  return (
    <Note tone="warn" title={`${names} ${who.length > 1 ? 'ask' : 'asks'} for the signed order`}>
      {!d ? 'Choose the exact file you filed with, below. It is encrypted on your device, and only the custodians can open it.'
        : d.boxes.length ? 'Choose “Share with everyone who is ready” below. Your passkey gives the file to the custodians only, and Warrant Desk cannot open it.'
          : `Only ${d.addedBy ?? 'the officer who sent it'} can share it: the file is locked to their passkey and to the custodians’.`}
      {' '}Asked {dateTime(open.at(-1)!.requestedAt)}.
    </Note>
  );
}

/** The signed order behind a warrant: who can open it, or a way to add it. */
function Order({ w, orgId, canAdd }: { w: Warrant; orgId: string; canAdd: boolean }) {
  const qc = useQueryClient();
  const docs = useDocuments({ kind: 'order', orgId, fingerprint: w.docHash.toLowerCase() });
  const file = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState('');
  const add = useAction(async (name: string, bytes: Uint8Array) => {
    if ((await sha256Hex(bytes)) !== w.docHash.toLowerCase()) return setBad('This is not the file the warrant was filed with. It has to be exactly the same one.');
    await addDocument('order', orgId, name, bytes);
    await Promise.all(['documents', 'order-requests'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    toast('Encrypted and sent to the custodians');
  });
  return (
    <Sec title="The signed order" sub="Only the custodians and the officer who sent it can open it.">
      {docs.data && <Asked w={w} d={docs.data[0]} />}
      <Await q={docs} what="The order could not be loaded" lines={2}>
        {([d]) => d ? <DocumentItem d={d} readers /> : (
          <>
            <div className="pick">
              <Icon name="file" size={22} />
              <div><b>It was not sent in Warrant Desk</b><span>{canAdd ? 'Choose the file you filed with. It is encrypted on your device, and only the custodians can open it.' : 'The custodians need a copy from the officer who filed.'}</span></div>
              {canAdd && <Btn sm busy={add.busy} onClick={() => { setBad(''); add.setError(null); file.current?.click(); }}>{add.busy ? 'Sending…' : 'Choose file'}</Btn>}
            </div>
            <FileInput label="The signed order" accept={ACCEPT} inputRef={file} onFile={(f) => { const no = unsendable(f.bytes); if (no) setBad(no); else void add.run(f.name, f.bytes); }} />
            {bad && <p className="fe" role="alert"><Icon name="alert" size={15} />{bad}</p>}
            <ErrorNote error={add.error} />
          </>
        )}
      </Await>
    </Sec>
  );
}

const STANDING = ['pending', 'approved', 'disclosed'];

/** Asking Warrant Desk to block the account a warrant names, and what became of it. */
function Block({ w }: { w: Warrant }) {
  const qc = useQueryClient();
  const requests = useBlockRequests(w.id);
  const deny = useDenyList();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const account = w.subject.named ?? w.revealed;
  const standing = STANDING.includes(w.status);
  const refresh = () => qc.invalidateQueries({ queryKey: ['block-requests'] });
  const ask = useAction(async () => {
    await askToBlock(w.id, reason.trim(), note.trim());
    await refresh();
    setAsking(false);
    toast('Sent to Warrant Desk');
  });
  const withdraw = useAction(async (id: string) => {
    await withdrawBlockRequest(id);
    await refresh();
    toast('Your request was withdrawn');
  });
  const list = requests.data ?? [];
  if (!standing && !list.length) return null;
  const listed = account ? deny.data?.accounts.find((d) => d.account === account) : undefined;
  const open = list.find((r) => !r.decidedAt);
  const last = list.find((r) => r.decidedAt && r.outcome !== 'withdrawn');
  const reasonOk = reason.trim().length >= 3;
  const start = () => { setReason(''); setNote(''); setTried(false); ask.setError(null); setAsking(true); };
  const askBtn = (label: string) => <Btn sm icon="ban" onClick={start}>{label}</Btn>;

  return (
    <Sec title="Block the account" sub="If money is at risk, Warrant Desk can stop the account from sending, receiving, moving money in or withdrawing.">
      <Await q={requests} what="Your requests could not be loaded" lines={2}>
        {() => listed ? (
          <Note tone="ok" title="The account is blocked">Since {date(listed.at)}. The reason on the public record: “{listed.reason}”. <TxLink tx={listed.tx} /></Note>
        ) : open ? (
          <Note title="Waiting for Warrant Desk" action={<Btn sm busy={withdraw.busy} onClick={() => void withdraw.run(open.id)}>Withdraw</Btn>}>
            {open.requestedBy ?? 'Someone'} asked on {dateTime(open.requestedAt)}, with the reason “{open.reason}”. You are emailed when they decide.
          </Note>
        ) : !standing ? (
          last?.outcome === 'declined' ? <Note tone="warn" title="Warrant Desk did not block it">Their answer: “{last.answer}”</Note> : null
        ) : !account ? (
          <p>The public record hides this account, and a block is public: it would tell the holder. To ask for one, tell the holder first, from this page.</p>
        ) : last?.outcome === 'declined' ? (
          <Note tone="warn" title="Warrant Desk did not block it" action={askBtn('Ask again')}>Their answer: “{last.answer}”</Note>
        ) : (
          <div className="acts">{askBtn('Ask Warrant Desk to block it')}</div>
        )}
      </Await>
      <ErrorNote error={withdraw.error} />
      {asking && (
        <Dialog title="Ask Warrant Desk to block this account?" onClose={() => setAsking(false)} busy={ask.busy} footer={<><Btn onClick={() => setAsking(false)} disabled={ask.busy}>Cancel</Btn><Btn kind="dng" submit="block-ask" busy={ask.busy}>Send the request</Btn></>}>
          <form id="block-ask" onSubmit={onSubmit(() => { setTried(true); if (reasonOk) void ask.run(); })}>
            <p>Account <Addr id={account!} /></p>
            <AreaField label="Reason for the public record" max={160} value={reason} onChange={setReason} help="If they block it, this is published with the warrant number. Say what it rests on, and leave out personal details." error={tried && !reasonOk ? 'Write a reason that can be published.' : undefined} />
            <AreaField label="Note for Warrant Desk" optional max={2000} rows={4} value={note} onChange={setNote} help="Only Warrant Desk staff read this. For example, why it is urgent or what the money is." />
            <Checks items={[['warn', 'Warrant Desk decides', 'Only its compliance desk can block an account. You are emailed the answer.'], ['ok', 'The holder is told', 'If the account is blocked, they are emailed the public reason.'], ['ok', 'Nothing is taken', 'The balance stays in the account. A block only stops it moving.']]} />
            <ErrorNote error={ask.error} />
          </form>
        </Dialog>
      )}
    </Sec>
  );
}

export default function WarrantDetail() {
  const { id } = useParams();
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const warrants = useWarrants();
  const council = useCouncil();
  const [subject, setSubject] = useState('');
  const [bad, setBad] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const [records, setRecords] = useState<Statement | null>(null);
  const [dialog, setDialog] = useState<'withdraw' | 'tell' | null>(null);
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));

  const refresh = async () => {
    const r = await api<{ warrants: Warrant[] }>('/public/warrants');
    qc.setQueryData(['warrants'], r);
    return r.warrants.find((x) => x.id === Number(id));
  };
  const typed = subject.trim();
  const isAddress = StrKey.isValidContract(typed) || StrKey.isValidEd25519PublicKey(typed);
  const hidden = Boolean(w?.subject.sealed && !w.revealed);
  const open = useAction(async () => {
    setSteps([]);
    setRecords(await collect(ctx!.account!, w!, council.data!, w!.subject.named ?? w!.revealed ?? typed, refresh, (s) => setSteps((p) => [...p, s])));
    await refresh();
    setSteps([]);
  });
  const start = () => {
    if (hidden && !isAddress) return setBad('Enter the complete address: 56 characters, starting with C or G.');
    setBad('');
    void open.run();
  };
  const withdraw = useAction(async () => {
    await withdrawWarrant(ctx!.account!, w!.id);
    await refresh();
    setDialog(null);
    toast(`Warrant #${w!.id} was withdrawn`);
  });
  const tell = useAction(async () => {
    await revealSubject(ctx!.account!, w!.id, typed, w!.docHash);
    await refresh();
    setDialog(null);
    toast('The account holder is being told');
  });

  if (!ctx) return <NotFound />;
  const back: [string, string] = ['Warrants', `/org/${ctx.org.id}/warrants`];
  if (warrants.isPending || council.isPending) return <><Head title="Warrant" back={back} /><Loading lines={7} big /></>;
  if (!warrants.data || !council.data) return <><Head title="Warrant" back={back} /><Failed what="This warrant could not be loaded" retry={() => { void warrants.refetch(); void council.refetch(); }} /></>;
  if (!w) return <><Head title="Warrant" back={back} /><Empty icon="doc" title={`There is no warrant #${id}`} action={<Btn to={back[1]}>Back to warrants</Btn>}>Check the number. A warrant filed in the last minute may take a moment to appear.</Empty></>;

  const ours = w.requester === ctx.account?.address;
  const act = ours && ctx.canSign;
  const openable = w.status === 'approved' || w.status === 'disclosed';
  const yes = w.votes.filter((v) => v.approve).length;
  const again = <Btn sm to={`${back[1]}/new`}>File a new warrant</Btn>;
  const addressField = (help: string) => <TextField label="Account address" mono placeholder="C…" value={subject} onChange={(v) => { setSubject(v); setBad(''); }} error={bad || undefined} help={help} />;

  const next = !ours ? <Note title="Another authority filed this">You can read this warrant, as anyone can, but not act on it.</Note>
    : !ctx.canSign ? <Note tone="warn" title="You can look, but not act" action={<Btn sm to={`/org/${ctx.org.id}?tab=signing`}>See who can sign</Btn>}>You need signing access. Records can only be opened with the passkey of the officer who filed.</Note>
      : records ? <Note tone="ok" title="The records are open below">They close when you leave this page. You can open them again at any time.</Note>
        : openable ? (
          <section className="next" data-tour="open">
            <h2>{w.status === 'approved' ? 'Open the records' : 'Open the records again'}</h2>
            <p>{w.status === 'approved' && w.expiresAt && <>You have until <b>{unixDateTime(w.expiresAt)}</b>. </>}Two custodians each send part of what is needed, and your browser puts it together. Warrant Desk never sees the result. Only the officer who filed can do this, with the same passkey.</p>
            {hidden && !open.busy && addressField('The public record hides this account, so the network needs you to say which one you mean. It is checked against the fingerprint you published.')}
            {open.busy || open.error != null ? <Flow steps={steps} plan={[OPEN.key, OPEN.check, OPEN.join]} error={open.error} /> : null}
            {!open.busy && <div className="acts"><Btn kind="pri" icon="finger" first="open" onClick={start}>{open.error ? 'Try again' : 'Open records'}</Btn></div>}
          </section>
        ) : w.status === 'pending' ? (
          <section className="next"><h2>Waiting for {yes ? 'one more approval' : 'two approvals'}</h2><p>Check below that the custodians can open your signed order. They need it to decide.</p><div className="acts"><Btn onClick={() => setDialog('withdraw')}>Withdraw this warrant</Btn></div></section>
        ) : w.status === 'rejected' ? <Note tone="bad" title="Two custodians refused" action={again}>Nothing was opened. Their notes are below. If you can address them, file a new warrant.</Note>
          : w.status === 'expired' ? <Note tone="warn" title="The approval ran out" action={again}>The records were not opened in time. To ask again, file a new warrant.</Note>
            : <Note title="You withdrew this warrant" action={again}>Nothing was opened. It stays on the public record.</Note>;

  return (
    <>
      <Head title={`Warrant #${w.id}`} sub={w.reference} actions={<WarrantTag status={w.status} />} back={back} />
      <WarrantTrack w={w} />
      {next}
      {records && <Records s={records} />}
      <div className="split">
        <WarrantPaper w={w} />
        <div>
          {ours && ctx.org.role !== 'member' && <Order w={w} orgId={ctx.org.id} canAdd={w.status === 'pending'} />}
          {ours && ctx.org.role !== 'member' && <Block w={w} />}
          <Sec title="What each custodian decided"><Decisions w={w} council={council.data} /></Sec>
          {act && hidden && w.status !== 'withdrawn' && (
            <Sec title="The account holder has not been told">
              <p>Notice is due on <b>{unixDate(w.embargoUntil)}</b>. {w.status === 'disclosed'
                ? 'The custodians’ nodes tell them on that date.'
                : 'Once the records have been opened, the custodians’ nodes tell them on that date. If the records are never opened, you have to do it from here.'} If secrecy is no longer needed, tell them now.</p>
              <Btn onClick={() => { setBad(''); tell.setError(null); setDialog('tell'); }}>Tell the holder now</Btn>
            </Sec>
          )}
        </div>
      </div>
      <OnRecord w={w} council={council.data} />

      {dialog === 'withdraw' && (
        <Dialog title={`Withdraw warrant #${w.id}?`} onClose={() => setDialog(null)} busy={withdraw.busy} footer={<><Btn onClick={() => setDialog(null)} disabled={withdraw.busy}>Keep it</Btn><Btn kind="dng" icon="finger" busy={withdraw.busy} onClick={() => withdraw.run()}>Withdraw</Btn></>}>
          <p>The custodians stop deciding and nothing is opened. The warrant and its withdrawal stay on the public record.</p>
          <Note tone="warn" title="This can’t be undone">To ask again you would file a new warrant.</Note>
          <ErrorNote error={withdraw.error} />
        </Dialog>
      )}
      {dialog === 'tell' && (
        <Dialog title="Tell the account holder now?" onClose={() => setDialog(null)} busy={tell.busy} footer={<><Btn onClick={() => setDialog(null)} disabled={tell.busy}>Keep waiting</Btn><Btn kind="pri" icon="finger" submit="tell" busy={tell.busy}>Tell them now</Btn></>}>
          <p>The account address is added to the public record and the holder is emailed. This does not change whether the records can be opened.</p>
          <Note tone="warn" title="This can’t be undone">The account cannot be hidden again.</Note>
          <form id="tell" onSubmit={onSubmit(() => { if (isAddress) void tell.run(); else setBad('Enter the complete address: 56 characters, starting with C or G.'); })}>
            {addressField('The network checks it against the fingerprint you published. Use the same passkey that filed the warrant.')}
          </form>
          <ErrorNote error={tell.error} />
        </Dialog>
      )}
      {hidden && <p className="fine"><Term k="delay">Why is the account hidden?</Term></p>}
    </>
  );
}
