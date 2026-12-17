/** Identity and business checks, shared by a person's pages and an organization's. */
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type BusinessDetails, type Verification, api } from '../lib/client';
import { Papers } from './documents';
import { Btn, Dialog, ErrorNote, TextField, onSubmit, toast, useAction } from './kit';

/** Correcting a legal name, possible until verification locks it. */
export function LegalNameDialog({ value, label = 'Legal name', help, onSave, onClose }: { value: string; label?: string; help: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState(value);
  const save = useAction(async () => {
    await onSave(draft.trim());
    toast('Name saved');
    onClose();
  });
  const same = draft.trim() === value || draft.trim().length < 2;
  return (
    <Dialog title="Correct the legal name" onClose={onClose} busy={save.busy} footer={<><Btn onClick={onClose} disabled={save.busy}>Cancel</Btn><Btn kind="pri" submit="rename" busy={save.busy} disabled={same}>Save</Btn></>}>
      <form id="rename" onSubmit={onSubmit(() => !same && save.run())}>
        <TextField label={label} help={help} value={draft} max={120} onChange={setDraft} autoComplete="name" />
        <ErrorNote error={save.error} />
      </form>
    </Dialog>
  );
}

/** Opens Self's verification page; Self brings the person back to /verify. */
export function useSelfStart() {
  return useAction(async () => {
    const { url } = await api<{ url: string }>('/kyc/start', {});
    window.location.assign(url);
    // Stay busy while the browser leaves the page.
    await new Promise((r) => setTimeout(r, 15_000));
  });
}

/**
 * After Self sends the person back: asks the API to check the session until
 * the outcome is in. The signed webhook decides; this only follows it.
 */
export function useSelfReturn(result: string | null, v: Verification) {
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(result === 'done');
  const [tries, setTries] = useState(0);
  const busy = useRef(false);
  const settled = v.status === 'approved' || v.status === 'rejected' || v.status === 'on_hold' || (v.status === 'retry' && Boolean(v.reason));
  useEffect(() => {
    if (!waiting || settled) {
      setWaiting(false);
      return;
    }
    const t = setTimeout(async () => {
      if (busy.current) return;
      busy.current = true;
      await api('/kyc/refresh', {}).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: ['me'] });
      busy.current = false;
      if (tries >= 40) setWaiting(false);
      else setTries((n) => n + 1);
    }, 3000);
    return () => clearTimeout(t);
  }, [waiting, settled, tries, qc]);
  return waiting && !settled;
}

/** A business's registration, checked by a person at Warrant Desk. */
export function BusinessForm({ orgId, initial, disabled }: { orgId: string; initial?: BusinessDetails | null; disabled?: boolean }) {
  const qc = useQueryClient();
  const [d, setD] = useState<BusinessDetails>({ registrationNumber: '', registry: '', address: '', website: '', ...initial });
  const submit = useAction(async () => {
    await api(`/orgs/${orgId}/kyb`, {
      registrationNumber: d.registrationNumber.trim(),
      registry: d.registry.trim(),
      address: d.address.trim(),
      ...(d.website?.trim() ? { website: d.website.trim() } : {}),
    });
    await qc.invalidateQueries({ queryKey: ['org', orgId] });
    toast('Sent. Warrant Desk will email you.');
  });
  const set = (k: keyof BusinessDetails) => (v: string) => setD({ ...d, [k]: v });
  return (
    <form className="narrow" onSubmit={onSubmit(() => submit.run())}>
      <TextField label="Registration number" placeholder="For example 00441710" value={d.registrationNumber} onChange={set('registrationNumber')} required />
      <TextField label="Official register" placeholder="For example the national companies register" value={d.registry} onChange={set('registry')} required />
      <TextField label="Registered address" value={d.address} onChange={set('address')} required />
      <TextField label="Website" optional type="url" placeholder="https://" value={d.website ?? ''} onChange={set('website')} />
      <p className="lbl">Registration certificate <span className="fine-i">optional</span></p>
      <p className="fine">Or another official paper that shows the name, number and address. Only Warrant Desk staff who check businesses, and the person who adds it, can open it.</p>
      <Papers kind="business" orgId={orgId} canAdd addLabel="Add a certificate" />
      <ErrorNote error={submit.error} />
      <div className="acts"><Btn kind="pri" submit busy={submit.busy} disabled={disabled || !d.registrationNumber.trim() || !d.registry.trim() || !d.address.trim()}>{submit.busy ? 'Sending…' : 'Send for checking'}</Btn></div>
      <p className="fine">A person at Warrant Desk compares these with the register. You get an email with the result. The legal name is locked once the business is verified.</p>
    </form>
  );
}
