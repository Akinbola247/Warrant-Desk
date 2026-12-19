/**
 * Documents, in the browser: encrypted here before they are sent, with the
 * file's key shared to the passkey of each person who may open it, and opened
 * here with the reader's own passkey. The server never holds a key or a name.
 */
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, type Me, api, apiBytes, heldPasskey, me as fetchMe, passkeyRoot } from './client';
import { setUpReceiving, setUpReceivingAny } from './access';
import { sha256Hex } from './format';

export type DocumentKind = 'order' | 'business' | 'authority' | 'custodian';

interface Box { credentialId: string; sealed: { epk: string; nonce: string; ciphertext: string } }
interface SealingKey { credentialId: string; publicKey: string }

/** A custodian, or Warrant Desk's staff, as readers of a document. */
export interface Readers {
  name: string;
  seat?: number;
  people: number;
  /** How many of them have a passkey that can receive documents. */
  ready: number;
  /** How many this document has been shared with. */
  able: number;
  openedAt: string | null;
}

export interface Doc {
  id: string;
  fingerprint: string;
  size: number;
  /** The name and type, encrypted. */
  info: string;
  addedAt: string;
  addedBy: string | null;
  /** The document's key, sealed to each of this person's passkeys. Empty if it is not shared with them. */
  boxes: Box[];
  readers: Readers[];
  /** People who may open it but were not ready when it was shared. */
  missing: SealingKey[];
  /** For an authority's paper: named in a proposal, so it has to stay. */
  putForward: boolean;
  removable: boolean;
}

export interface Opened { name: string; type: string; url: string }

const files = () => import('@warrant-desk/sdk/files');
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Base64 of a whole file, without building it one character at a time. */
const toB64 = (bytes: Uint8Array) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve((r.result as string).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes as BlobPart]));
  });

export const MAX_MB = 10;
export const ACCEPT = 'application/pdf,image/jpeg,image/png';

/** What the file really is, by how it begins. Only these are ever shown to anyone. */
function typeOf(b: Uint8Array): string | undefined {
  const starts = (...sig: number[]) => sig.every((x, i) => b[i] === x);
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  return undefined;
}

/** Why a file cannot be sent in Warrant Desk, or nothing. */
export function unsendable(bytes: Uint8Array): string | undefined {
  if (!bytes.length) return 'This file is empty.';
  if (bytes.length > MAX_MB * 1024 * 1024) return `This file is larger than ${MAX_MB} MB.`;
  if (!typeOf(bytes)) return 'Only PDF, JPEG and PNG files can be sent in Warrant Desk.';
  return undefined;
}

export interface Where { kind: DocumentKind; orgId?: string; account?: string; fingerprint?: string }
const query = (w: Where) => new URLSearchParams(Object.entries(w).filter((e): e is [string, string] => Boolean(e[1]))).toString();
export const list = (w: Where) => api<{ documents: Doc[] }>(`/documents?${query(w)}`).then((r) => r.documents);

export const useDocuments = (w: Where, enabled = true) =>
  useQuery({ queryKey: ['documents', w.kind, w.orgId ?? w.account, w.fingerprint ?? ''], queryFn: () => list(w), enabled, refetchInterval: 30_000 });

export interface OrderRequest { id: string; custodian: string; by?: string; requestedAt: string; answeredAt: string | null }

/** Requests to share a warrant's order: every one for its authority, a custodian's own for a custodian. */
export const useOrderRequests = (warrant: number | undefined, enabled = true) =>
  useQuery({
    queryKey: ['order-requests', warrant],
    queryFn: () => api<{ requests: OrderRequest[] }>(`/warrants/${warrant}/order-requests`).then((r) => r.requests),
    enabled: enabled && warrant !== undefined,
    refetchInterval: 30_000,
  });

/** A custodian asks the authority to share the order. Its passkey has to be able to receive the file first. */
export async function requestOrder(warrant: number) {
  await getReady();
  return api<{ requestedAt: string; authority: string; told: number; again: boolean }>(`/warrants/${warrant}/order-request`, {});
}

/** Makes sure this person's own passkey can receive documents; at most one prompt. */
async function getReady() {
  const { passkeys } = await fetchMe();
  if (passkeys.some((p) => p.can_receive)) return;
  if (!passkeys.length) throw new Error('You need a passkey first.');
  await setUpReceiving((await passkeyRoot(passkeys.map((p) => p.credential_id))).id);
}

/**
 * After signing in, publishes the key that others encrypt documents to, so
 * that people can be sent one without setting anything up. Only its public
 * half leaves the browser, and nothing is asked of the person.
 */
export function useReadyForDocuments(me: Me | null | undefined) {
  const qc = useQueryClient();
  const held = heldPasskey()?.id;
  const needs = me?.passkeys.some((p) => p.credential_id === held && !p.can_receive) ? held : undefined;
  useEffect(() => {
    if (!needs) return;
    // Harmless if it fails: it is tried again on the next visit, and by the pages that need it.
    void setUpReceiving(needs).then(() => Promise.all(['me', 'documents', 'access'].map((k) => qc.invalidateQueries({ queryKey: [k] }))), () => undefined);
  }, [needs, qc]);
}

/** Whether this person's own passkey can receive documents, and a way to make it so. */
export const canReceive = (me: Me | null | undefined) => Boolean(me?.passkeys.some((p) => p.can_receive));
export async function setUpThisDevice(me: Me) {
  await setUpReceivingAny(me.passkeys.map((p) => p.credential_id));
}

/** People whose work needs documents sent to them: custodians and Warrant Desk's staff. */
export const receivesDocuments = (me: Me | null | undefined) =>
  Boolean(me?.organizations.some((o) => (o.kind === 'custodian' || o.kind === 'operator') && o.role !== 'member'));

/**
 * Passes document keys on, in the background, to readers who became ready
 * after a file was sent. It uses the passkey this tab signed in with, so it
 * never prompts; documents locked to another passkey wait for that one.
 */
export function useShareInBackground(me: Me | null | undefined) {
  const qc = useQueryClient();
  const held = heldPasskey()?.id;
  const ready = Boolean(held && me?.passkeys.some((p) => p.credential_id === held && p.can_receive));
  const pending = useQuery({
    queryKey: ['documents', 'to-share'],
    queryFn: () => api<{ documents: Doc[] }>('/documents/to-share').then((r) => r.documents),
    enabled: ready,
    refetchInterval: 60_000,
  });
  useEffect(() => {
    const docs = (pending.data ?? []).filter((d) => d.boxes.some((b) => b.credentialId === held));
    if (!docs.length) return;
    let stopped = false;
    void (async () => {
      let shared = 0;
      for (const d of docs) {
        if (stopped) return;
        // Harmless if one fails: it is tried again on the next pass.
        shared += await shareOn(d).catch(() => 0);
      }
      if (shared) await Promise.all(['documents', 'order-requests'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    })();
    return () => { stopped = true; };
  }, [pending.data, held, qc]);
}

/** Encrypts a file and sends it. The people it is for can then open it, and nobody else. */
export async function addDocument(kind: DocumentKind, orgId: string, name: string, bytes: Uint8Array): Promise<void> {
  const bad = unsendable(bytes);
  if (bad) throw new Error(bad);
  await getReady();
  const { encryptFile, shareFileKey } = await files();
  const { keys } = await api<{ keys: SealingKey[] }>(`/documents/recipients?kind=${kind}&orgId=${orgId}`);
  const f = encryptFile(bytes, { name: name.slice(0, 200), type: typeOf(bytes)! });
  await api('/documents', {
    kind, orgId, fingerprint: f.fingerprint, size: bytes.length, info: await toB64(f.info), content: await toB64(f.content),
    keys: keys.map((k) => ({ credentialId: k.credentialId, sealed: shareFileKey(f.key, f.fingerprint, fromB64(k.publicKey), k.credentialId) })),
  });
}

/** Sends the order behind a warrant, unless the same file is already there from an earlier one. */
export async function sendOrder(orgId: string, name: string, bytes: Uint8Array): Promise<void> {
  const fingerprint = await sha256Hex(bytes);
  if ((await list({ kind: 'order', orgId, fingerprint })).length) return;
  await addDocument('order', orgId, name, bytes).catch((e) => {
    if (!(e instanceof ApiError && /already been added/.test(e.message))) throw e;
  });
}

async function keyOf(d: Doc): Promise<Uint8Array> {
  const { id, root } = await passkeyRoot(d.boxes.map((b) => b.credentialId));
  return (await files()).openFileKey(root, d.boxes.find((b) => b.credentialId === id)!.sealed, d.fingerprint, id);
}

/** Gives the document's key to people who may open it but were not ready before. */
export async function shareOn(d: Doc): Promise<number> {
  if (!d.missing.length) return 0;
  const [{ shareFileKey }, key] = await Promise.all([files(), keyOf(d)]);
  const keys = d.missing.map((m) => ({ credentialId: m.credentialId, sealed: shareFileKey(key, d.fingerprint, fromB64(m.publicKey), m.credentialId) }));
  return (await api<{ shared: number }>(`/documents/${d.id}/keys`, { keys })).shared;
}

/** Opens a document with this person's passkey. Fails unless it is exactly the file its fingerprint names. */
export async function openDocument(d: Doc): Promise<Opened> {
  const key = await keyOf(d);
  const [{ openFile, openFileInfo }, content] = await Promise.all([files(), apiBytes(`/documents/${d.id}/content`)]);
  const bytes = openFile(key, d.fingerprint, content);
  const type = typeOf(bytes);
  // Whoever sent it encrypted it, so its kind can only be checked here.
  if (!type) throw new Error('This is not a PDF, JPEG or PNG file, so it was not opened.');
  const { name } = openFileInfo(key, d.fingerprint, fromB64(d.info));
  void shareOn(d).catch(() => undefined);
  return { name, type, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type })) };
}

/** The document's name, when this tab can read it without asking for a passkey. */
export function useDocumentName(d: Doc): string | undefined {
  const held = heldPasskey()?.id;
  const box = d.boxes.find((b) => b.credentialId === held);
  return useQuery({
    queryKey: ['document-name', d.id, held],
    enabled: Boolean(box),
    staleTime: Infinity,
    queryFn: async () => (await files()).openFileInfo(await keyOf(d), d.fingerprint, fromB64(d.info)).name,
  }).data;
}

export const removeDocument = (d: Doc) => api(`/documents/${d.id}`, undefined, 'DELETE');

// ---------------------------------------------------------------- an authority's proposal

export interface Dossier { orgId: string; documents: string[] }

/**
 * The papers a proposal names. The text listing them is hashed here and
 * compared with the hash custodians vote on, and its details with the
 * proposal's own, so the list cannot be swapped for another.
 */
export async function dossierOf(hash: string, proposal: { account: string; name: string; country: string; kind: string }): Promise<Dossier | null> {
  let r: { orgId: string; manifest: string };
  try {
    r = await api(`/dossiers/${hash}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
  const m = JSON.parse(r.manifest) as { account: string; name: string; country: string; kind: string; documents: string[] };
  const same = (['account', 'name', 'country', 'kind'] as const).every((k) => m[k] === proposal[k]);
  if ((await sha256Hex(r.manifest)) !== hash || !same) throw new Error('The papers do not match what this proposal names on Stellar. Do not approve it.');
  return { orgId: r.orgId, documents: m.documents };
}
