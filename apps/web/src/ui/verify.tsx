import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type BusinessDetails, api, type Verification } from '../lib/client';
import { Country, ErrorNote, Field, Icon, Note, Spinner, Tag, TxLink, useAction } from './kit';
import { dateTime } from '../lib/format';

const STATUS: Record<Verification['status'], [Parameters<typeof Tag>[0]['tone'], string]> = {
  not_started: ['mut', 'Not verified'],
  pending: ['info', 'Checking'],
  on_hold: ['warn', 'On hold'],
  approved: ['ok', 'Verified'],
  retry: ['warn', 'Needs another try'],
  rejected: ['bad', 'Not accepted'],
};

/** A legal name that stays editable until verification finishes, then locks. */
export function LegalNameEditor({
  id,
  value,
  canEdit,
  locked,
  help,
  onSave,
}: {
  id: string;
  value: string;
  canEdit: boolean;
  locked: boolean;
  help: string;
  onSave: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = useAction(() => onSave(draft.trim()));
  if (!canEdit || locked) {
    return (
      <div className="stack-xs">
        <span>{value}</span>
        {locked && <span className="small muted">{help}</span>}
      </div>
    );
  }
  return (
    <div className="stack-s">
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input id={id} className="in" style={{ flex: '1 1 auto' }} value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)} />
        <button type="button" className="btn sec" disabled={save.busy || !draft.trim() || draft.trim() === value} onClick={() => save.run()}>
          {save.busy && <Spinner />}Save
        </button>
      </div>
      <span className="small muted">{help}</span>
      <ErrorNote error={save.error} />
    </div>
  );
}

export function VerificationTag({ v }: { v: Verification }) {
  const [tone, label] = STATUS[v.status] ?? ['mut', v.status];
  return (
    <Tag tone={tone} icon={v.status === 'approved' ? 'check' : undefined}>
      {label}
      {v.status === 'approved' && v.tier ? ` · ${v.tier}` : ''}
    </Tag>
  );
}

export function VerificationSummary({ v }: { v: Verification }) {
  return (
    <div className="stack-s">
      <div className="row"><VerificationTag v={v} />{v.country && <span className="small muted">Country: <Country code={v.country} /></span>}</div>
      {v.reason && v.status !== 'approved' && <Note tone={v.status === 'rejected' ? 'bad' : 'warn'}>{v.reason}</Note>}
      {v.onchain_tx && (
        <p className="small muted row-s">
          <Icon name="checkCircle" size={14} color="var(--ok)" />Recorded on-chain {v.onchain_at ? dateTime(v.onchain_at) : ''} · <TxLink tx={v.onchain_tx} />
        </p>
      )}
    </div>
  );
}

/** Sends the person to Self's verification page; Self brings them back to /verify. */
export function SelfStart({ v }: { v: Verification }) {
  const start = useAction(async () => {
    const { url } = await api<{ url: string }>('/kyc/start', {});
    window.location.assign(url);
  });
  if (v.status === 'approved' || v.status === 'rejected' || v.status === 'pending') return null;
  return (
    <div className="stack-s">
      <div>
        <button className="btn pri lg" disabled={start.busy} onClick={() => start.run()}>
          {start.busy ? <Spinner /> : <Icon name="scan" size={16} />}
          {start.busy ? 'Opening Self…' : v.status === 'not_started' ? 'Verify with Self' : 'Try again with Self'}
        </button>
      </div>
      <ErrorNote error={start.error} />
    </div>
  );
}

/**
 * After Self sends the person back: asks the API to check the session until
 * the outcome is in. The signed webhook decides; this only follows it.
 */
export function useSelfReturn(result: string | null, v: Verification) {
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(result === 'done');
  const tries = useRef(0);
  const settled = v.status === 'approved' || v.status === 'rejected' || v.status === 'on_hold' || (v.status === 'retry' && Boolean(v.reason));
  useEffect(() => {
    if (!waiting || settled) {
      setWaiting(false);
      return;
    }
    const t = setTimeout(async () => {
      tries.current += 1;
      await api('/kyc/refresh', {}).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: ['me'] });
      if (tries.current >= 40) setWaiting(false);
    }, 3000);
    return () => clearTimeout(t);
  }, [waiting, settled, v.status, qc]);
  return waiting && !settled;
}

/** A business's registration, for the operator's compliance desk. */
export function BusinessForm({ orgId, initial, onDone }: { orgId: string; initial?: BusinessDetails | null; onDone: () => void }) {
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
    onDone();
  });
  const set = (k: keyof BusinessDetails) => (e: ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: e.target.value });
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        submit.run();
      }}
    >
      <div className="grid2">
        <Field label="Registration number" htmlFor="kyb-num"><input id="kyb-num" className="in" value={d.registrationNumber} onChange={set('registrationNumber')} required /></Field>
        <Field label="Registry" htmlFor="kyb-reg" help="The official register the business is entered in, e.g. Companies House"><input id="kyb-reg" className="in" value={d.registry} onChange={set('registry')} required /></Field>
        <Field label="Registered address" htmlFor="kyb-addr"><input id="kyb-addr" className="in" value={d.address} onChange={set('address')} required /></Field>
        <Field label="Website (optional)" htmlFor="kyb-web"><input id="kyb-web" className="in" type="url" placeholder="https://" value={d.website ?? ''} onChange={set('website')} /></Field>
      </div>
      <div className="row">
        <button className="btn pri" disabled={submit.busy}>{submit.busy && <Spinner />}{submit.busy ? 'Submitting…' : 'Submit for review'}</button>
        <button type="button" className="btn sec" onClick={onDone}>Cancel</button>
      </div>
      <ErrorNote error={submit.error} />
    </form>
  );
}
