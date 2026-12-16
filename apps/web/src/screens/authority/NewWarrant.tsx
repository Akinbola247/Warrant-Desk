import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { accountOf, fileWarrant, profileFor, requesterOf, useStore, type WarrantInput } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { daysBetween, short } from '../../lib/format';
import { IDS } from '../../lib/seed';
import type { RequesterKind } from '../../lib/types';
import { ErrorNote, Field, Icon, Note, PageHead, Tag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';
import { Progress } from './Apply';

const BASIS: Record<RequesterKind, string[]> = {
  tax: ['Tax audit notice', 'Tax assessment dispute'],
  regulator: ['AML investigation', 'Fraud investigation', 'Suspicious activity report follow-up'],
  court: ['Court order', 'Subpoena'],
};

const SAMPLE_DOC = `NOTICE OF TAX AUDIT
Reference: TA/2026/0577
Taxpayer: holder of the account named in this warrant
Period under audit: 1 March 2026 to 31 March 2026
Grounds: declared income for March 2026 differs from employer filings.
Issued under the tax administration statute, section 26.`;

export default function NewWarrant() {
  const s = useStore();
  const nav = useNavigate();
  const r = requesterOf(s, s.session.requesterId);
  const [f, setF] = useState<WarrantInput>({
    subject: r?.country === 'NG' ? IDS.ada : '',
    from: '2026-03-01',
    to: '2026-03-31',
    basis: BASIS[r?.kind ?? 'tax'][0],
    reference: r?.kind === 'tax' ? 'TA/2026/0577' : '',
    document: '',
    embargoDays: 0,
  });
  const [fileName, setFileName] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof WarrantInput>(k: K, v: WarrantInput[K]) => setF((x) => ({ ...x, [k]: v }));

  if (!r || r.status !== 'accredited')
    return (
      <RoleShell role="authority">
        <PageHead title="File a warrant" sub="Only accredited authorities can file." />
        {r && (
          <div style={{ maxWidth: 720 }}>
            <Progress s={s} r={r} />
          </div>
        )}
      </RoleShell>
    );

  const subject = accountOf(s, f.subject.trim());
  const profile = subject ? profileFor(s, subject.country) : profileFor(s, r.country);
  const rule = profile.rules[r.kind];
  const days = f.from && f.to && f.to >= f.from ? daysBetween(f.from, f.to) : 0;
  const checks: { label: string; ok: boolean | null; detail: string }[] = [
    { label: 'You are accredited', ok: true, detail: `${r.name}` },
    { label: 'Account exists', ok: f.subject ? !!subject : null, detail: subject ? `${short(subject.id)} · resident in ${countryName(subject.country)}` : 'Paste a Stellar address' },
    {
      label: 'Account is in your country',
      ok: subject ? subject.country === r.country : null,
      detail: `You can file for ${countryName(r.country)} residents only`,
    },
    { label: 'Account is bound to the auditor key', ok: subject ? subject.auditorBound : null, detail: 'Otherwise nobody can decrypt it' },
    {
      label: 'Date range is within the limit',
      ok: days ? rule.maxWindowDays == null || days <= rule.maxWindowDays : null,
      detail: `${days || '—'} days · limit ${rule.maxWindowDays ?? 'set by the order'}${rule.maxWindowDays ? ' days' : ''} (${profile.name})`,
    },
    {
      label: 'Embargo is allowed',
      ok: f.embargoDays <= rule.maxEmbargoDays,
      detail: rule.maxEmbargoDays === 0 ? 'Not allowed for this kind of request' : `${f.embargoDays} of up to ${rule.maxEmbargoDays} days`,
    },
    { label: 'Legal-basis document attached', ok: !!f.document.trim(), detail: f.document.trim() ? fileName || 'Text pasted' : 'Its hash goes on-chain; the file does not' },
  ];
  const failing = checks.filter((c) => c.ok === false);
  const residents = s.accounts.filter((a) => a.review === 'approved' && a.kind === 'person');

  async function submit() {
    setErr(null);
    setBusy(true);
    try {
      const w = await fileWarrant(r!.id, f);
      nav(`/authority/warrants/${w.id}`);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <RoleShell role="authority">
      <PageHead
        crumb={
          <Link to="/authority" className="crumb">
            <Icon name="back" size={14} /> Warrants
          </Link>
        }
        title="File a warrant"
        sub="One account, one date range, one reason. The warrant registry contract checks every rule on the right; custodians then decide."
      />
      <div className="split">
        <div className="stack">
          <section className="card">
            <div className="card-b stack">
              <Field label="Account (Stellar address)" htmlFor="ws" help="From your investigation: an invoice, a payslip, a bank record.">
                <input id="ws" className="in mono" value={f.subject} onChange={(e) => set('subject', e.target.value.trim())} placeholder="G…" />
              </Field>
              <details>
                <summary className="small" style={{ cursor: 'pointer', color: 'var(--teal)' }}>
                  Demo shortcut: pick a known account
                </summary>
                <div className="row-s" style={{ marginTop: 8 }}>
                  {residents.map((a) => (
                    <button key={a.id} type="button" className="btn sec sm" onClick={() => set('subject', a.id)}>
                      {a.name} · {countryName(a.country)}
                    </button>
                  ))}
                </div>
              </details>
              <div className="grid2">
                <Field label="From" htmlFor="wf">
                  <input id="wf" className="in" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} />
                </Field>
                <Field label="To (inclusive)" htmlFor="wt">
                  <input id="wt" className="in" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} />
                </Field>
                <Field label="Reason" htmlFor="wb">
                  <select id="wb" className="in" value={f.basis} onChange={(e) => set('basis', e.target.value)}>
                    {BASIS[r.kind].map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Your case reference" htmlFor="wr">
                  <input id="wr" className="in mono" value={f.reference} onChange={(e) => set('reference', e.target.value)} />
                </Field>
              </div>
              {rule.maxEmbargoDays > 0 ? (
                <Field
                  label="Delay the holder's notice (embargo)"
                  htmlFor="wem"
                  help={`Up to ${rule.maxEmbargoDays} days. The public log still shows the warrant, with the account hidden until then.`}
                >
                  <input id="wem" className="in num" style={{ maxWidth: 160 }} value={f.embargoDays} onChange={(e) => set('embargoDays', Number(e.target.value.replace(/\D/g, '')) || 0)} />
                </Field>
              ) : (
                <div className="row-s small muted">
                  <Icon name="info" size={14} /> {r.kind === 'tax' ? 'Tax' : 'These'} warrants can't be kept secret: the holder sees it as soon as it's filed.
                </div>
              )}
              <Field label="Legal-basis document" htmlFor="wd" help="Custodians read it before voting. Only its SHA-256 hash goes on-chain.">
                <div className="row">
                  <input
                    id="wd"
                    type="file"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setFileName(file.name);
                      set('document', `${file.name}\n${await file.text()}`);
                    }}
                  />
                  <button
                    type="button"
                    className="btn sec sm"
                    onClick={() => {
                      setFileName('audit-notice-TA-2026-0577.txt');
                      set('document', SAMPLE_DOC);
                    }}
                  >
                    Use sample audit notice
                  </button>
                </div>
              </Field>
              {f.document && <pre className="hash" style={{ whiteSpace: 'pre-wrap', margin: 0, maxHeight: 140, overflow: 'auto' }}>{f.document}</pre>}
            </div>
            <div className="card-f between">
              <span className="small muted">
                {failing.length ? 'The contract will refuse this, and the refusal goes on the public log.' : 'Signed with your officer passkey.'}
              </span>
              <button className={`btn ${failing.length ? 'dng' : 'pri'}`} disabled={!f.subject || !f.from || !f.to || busy} onClick={submit}>
                {failing.length ? 'File anyway' : 'Sign and file on-chain'}
              </button>
            </div>
          </section>
          <ErrorNote error={err} />
        </div>

        <aside className="stack">
          <div className="card">
            <div className="card-h">
              <h3>Contract checks</h3>
              <Tag tone={failing.length ? 'bad' : 'ok'}>{failing.length ? `${failing.length} failing` : 'All pass'}</Tag>
            </div>
            <ul className="timeline card-b">
              {checks.map((c) => (
                <li key={c.label}>
                  <span className={`dot ${c.ok === true ? 'ok' : c.ok === false ? 'bad' : ''}`} />
                  <div className="strong small">{c.label}</div>
                  <div className="xs muted">{c.detail}</div>
                </li>
              ))}
            </ul>
          </div>
          <Note tone="info" title="Try a refusal">
            Change the range to 1 Jan 2025 – 30 Jun 2026 (546 days), or pick an account outside {countryName(r.country)}. The contract answers
            WarrantTooBroad or OutOfJurisdiction and logs it publicly.
          </Note>
        </aside>
      </div>
    </RoleShell>
  );
}
