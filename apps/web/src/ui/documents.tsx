/** Encrypted documents on a page: adding, opening and who can read them. */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { ACCEPT, type Doc, type DocumentKind, MAX_MB, type Opened, type Readers, addDocument, canReceive, openDocument, receivesDocuments, removeDocument, setUpThisDevice, shareOn, unsendable, useDocumentName, useDocuments } from '../lib/documents';
import { useMe } from '../lib/queries';
import { date } from '../lib/format';
import { Await, Btn, type CheckState, Checks, Dialog, ErrorNote, Icon, Note, toast, useAction } from './kit';

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Reads a chosen file into memory. */
export interface Chosen { name: string; bytes: Uint8Array }

export function FileInput({ label, accept, inputRef, onFile }: { label: string; accept?: string; inputRef: React.RefObject<HTMLInputElement | null>; onFile: (f: Chosen) => void }) {
  return (
    <input
      ref={inputRef} type="file" hidden aria-label={label} accept={accept}
      onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) onFile({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      }}
    />
  );
}

/** Where each reader stands with one document. */
export const readerChecks = (readers: Readers[]): [CheckState, ReactNode, ReactNode?][] =>
  readers.map((r) => r.openedAt ? ['ok', `${r.name} opened it`, date(r.openedAt)]
    : r.able ? ['ok', `${r.name} can open it`]
      : r.ready ? ['warn', `${r.name} does not have it yet`, 'They are ready now. Share it with them.']
        : ['warn', `${r.name} cannot open it yet`, r.people ? 'Someone there has to sign in to Warrant Desk first. Then you can share it with them.' : 'No one has joined there yet.']);

export function useOpened() {
  const qc = useQueryClient();
  const [opened, setOpened] = useState<Opened | null>(null);
  const url = useRef<string>(undefined);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);
  const open = useAction(async (d: Doc) => {
    const o = await openDocument(d);
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = o.url;
    setOpened(o);
    await qc.invalidateQueries({ queryKey: ['documents'] });
  });
  return { opened, open };
}

/** An opened document: read it in a new tab, or keep a copy. */
export const OpenedActions = ({ o }: { o: Opened }) => (
  <span className="acts">
    <a className="btn pri sm" href={o.url} target="_blank" rel="noreferrer"><Icon name="eye" size={17} /><span>Read it</span></a>
    <a className="btn sec sm" href={o.url} download={o.name}><Icon name="in" size={17} /><span>Save a copy</span></a>
  </span>
);

/** One document: its name when this person can read it, and what they may do with it. */
export function DocumentItem({ d, readers }: { d: Doc; readers?: boolean }) {
  const qc = useQueryClient();
  const name = useDocumentName(d);
  const { opened, open } = useOpened();
  const [removing, setRemoving] = useState(false);
  const refresh = () => Promise.all(['documents', 'order-requests'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const share = useAction(async () => {
    const n = await shareOn(d);
    await refresh();
    if (n) toast('Shared. They can open it now.');
  });
  const remove = useAction(async () => {
    await removeDocument(d);
    await refresh();
    toast('The document was removed');
  });
  const title = opened?.name ?? name ?? 'Encrypted document';
  return (
    <div className="docu">
      <div className="pick">
        <Icon name="doc" size={22} />
        <div><b>{title}</b><span>{size(d.size)}. Added {date(d.addedAt)}{d.addedBy && ` by ${d.addedBy}`}</span></div>
        {opened ? <OpenedActions o={opened} /> : d.boxes.length > 0 && <Btn sm icon="lock" busy={open.busy} onClick={() => open.run(d)}>{open.busy ? 'Opening…' : 'Open'}</Btn>}
        {d.removable && <Btn sm label={`Remove ${title}`} onClick={() => { remove.setError(null); setRemoving(true); }}>Remove</Btn>}
      </div>
      {!d.boxes.length && <p className="fine">It is not shared with your passkey. {d.addedBy ? `Only ${d.addedBy} and the people it was sent to can open it.` : 'Only the people it was sent to can open it.'}</p>}
      <ErrorNote error={open.error} />
      {readers && <Checks items={readerChecks(d.readers)} />}
      {readers && d.missing.length > 0 && <Btn sm icon="finger" busy={share.busy} onClick={() => share.run()}>Share with everyone who is ready</Btn>}
      <ErrorNote error={share.error} />
      {removing && (
        <Dialog title="Remove this document?" onClose={() => setRemoving(false)} busy={remove.busy} footer={<><Btn onClick={() => setRemoving(false)} disabled={remove.busy}>Keep it</Btn><Btn kind="dng" busy={remove.busy} onClick={() => remove.run()}>Remove</Btn></>}>
          <p>Warrant Desk deletes its encrypted copy of <b>{title}</b>. Nobody can open it here any more. Copies people have already saved are not affected.</p>
          <ErrorNote error={remove.error} />
        </Dialog>
      )}
    </div>
  );
}

/** An organization's papers of one kind, with a way to add more. */
export function Papers({ kind, orgId, canAdd, addLabel, empty, readers }: { kind: DocumentKind; orgId: string; canAdd?: boolean; addLabel?: string; empty?: ReactNode; readers?: boolean }) {
  const qc = useQueryClient();
  const docs = useDocuments({ kind, orgId });
  const file = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState('');
  const add = useAction(async (f: Chosen) => {
    await addDocument(kind, orgId, f.name, f.bytes);
    await qc.invalidateQueries({ queryKey: ['documents'] });
    toast('Encrypted and added');
  });
  return (
    <Await q={docs} what="The documents could not be loaded" lines={2}>
      {(list) => (
        <div className="docs">
          {list.map((d) => <DocumentItem key={d.id} d={d} readers={readers} />)}
          {!list.length && empty}
          {canAdd && (
            <>
              <div className="acts"><Btn sm icon="plus" busy={add.busy} onClick={() => { setBad(''); add.setError(null); file.current?.click(); }}>{add.busy ? 'Encrypting and sending…' : list.length ? 'Add another' : addLabel ?? 'Add a document'}</Btn></div>
              <p className="fine">PDF, JPEG or PNG, up to {MAX_MB} MB. Encrypted on your device before it is sent.</p>
              <FileInput label={addLabel ?? 'Add a document'} accept={ACCEPT} inputRef={file} onFile={(f) => { const no = unsendable(f.bytes); setBad(no ?? ''); if (!no) void add.run(f); }} />
              {bad && <p className="fe" role="alert"><Icon name="alert" size={15} />{bad}</p>}
              <ErrorNote error={add.error} />
            </>
          )}
        </div>
      )}
    </Await>
  );
}

/** How the custodians stand with an order that was just sent. */
export function OrderReaders({ d }: { d: Doc }) {
  const waiting = d.readers.filter((r) => !r.able);
  if (!waiting.length) return <Note tone="ok" title="All three custodians can open the signed order">Only they and you can. Warrant Desk stores it encrypted and cannot read it.</Note>;
  return <Note tone="warn" title={`${waiting.map((r) => r.name).join(' and ')} cannot open the order yet`}>Someone there has to sign in to Warrant Desk first. Then you can share it from the warrant’s page, or another custodian can by opening it. You can also send them the file yourself.</Note>;
}

/** Publishes this device's receiving key with one passkey confirmation. */
export function ReceiveButton({ label = 'Set up now' }: { label?: string }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const setUp = useAction(async () => {
    await setUpThisDevice(me!);
    await Promise.all(['me', 'documents', 'order-requests'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    toast('Done. Documents sent to you can now reach you.');
  });
  return (
    <>
      <Btn sm kind="pri" icon="finger" busy={setUp.busy} disabled={!me} onClick={() => { setUp.setError(null); setUp.run(); }}>{setUp.busy ? 'Setting up…' : label}</Btn>
      <ErrorNote error={setUp.error} />
    </>
  );
}

/**
 * For custodians and staff whose passkey cannot receive documents yet: a
 * signed order sent now would not reach them, so it asks for the one step.
 */
export function ReceiveSetupBanner() {
  const me = useMe().data;
  const { pathname } = useLocation();
  // A warrant's review page says the same next to the order.
  if (!me || !receivesDocuments(me) || canReceive(me) || /\/review\/\d+/.test(pathname)) return null;
  return (
    <Note tone="warn" title="Set up your passkey to receive documents" action={<ReceiveButton />}>
      Signed orders and papers are encrypted to each reader’s passkey. Yours cannot receive them yet, so a file sent now would miss you. It takes one confirmation with your passkey.
    </Note>
  );
}
