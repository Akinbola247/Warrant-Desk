import { useState } from 'react';
import { applyAccreditation, requesterOf, scopeSummary, useStore, type ApplyInput } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import type { Requester, RequesterKind, State } from '../../lib/types';
import { CountrySelect, Field, Icon, Note, PageHead, RequesterTag, VoteDots } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

const KINDS: { v: RequesterKind; label: string; help: string }[] = [
  { v: 'tax', label: 'Tax authority', help: 'Tax audits. Never secret: the holder is told at once.' },
  { v: 'regulator', label: 'Financial regulator / FIU', help: 'Anti-money-laundering and fraud. May delay the notice for a limited time.' },
  { v: 'court', label: 'Court', help: 'Court orders. The window is whatever the order states.' },
];

export default function AuthorityApply() {
  const s = useStore();
  const current = requesterOf(s, s.session.requesterId);
  const [f, setF] = useState<ApplyInput>({ name: '', kind: 'tax', country: '', mandate: '', contactEmail: '', officers: [{ name: '', title: '' }] });
  const set = <K extends keyof ApplyInput>(k: K, v: ApplyInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const ok = f.name.trim().length > 3 && !!f.country && f.mandate.trim().length > 3 && /.+@.+\..+/.test(f.contactEmail) && f.officers.some((o) => o.name.trim());
  const preview: Requester | null = f.country ? { ...f, id: 'preview', status: 'applied', approvals: [], rejections: [], appliedAt: '' } : null;

  return (
    <RoleShell role="authority">
      <PageHead
        title="Apply for accreditation"
        sub="Authorities don't sign up like holders. The operator checks you are who you say, then the custodian council votes. Nothing can be filed until 2 of 3 custodians approve."
      />
      <div className="split">
        <div className="stack-l">
          {current && current.status !== 'accredited' && <Progress s={s} r={current} />}
          <form
            className="card"
            onSubmit={(e) => {
              e.preventDefault();
              if (ok) applyAccreditation({ ...f, officers: f.officers.filter((o) => o.name.trim()) });
            }}
          >
            <div className="card-h">
              <h3>New application</h3>
            </div>
            <div className="card-b stack">
              <fieldset className="stack-s" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="lbl" style={{ marginBottom: 6 }}>
                  Type of authority
                </legend>
                {KINDS.map((k) => (
                  <label key={k.v} className="choice">
                    <input type="radio" name="kind" checked={f.kind === k.v} onChange={() => set('kind', k.v)} />
                    <span>
                      <strong>{k.label}</strong>
                      <br />
                      <span className="small muted">{k.help}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="grid2">
                <Field label="Official name" htmlFor="an">
                  <input id="an" className="in" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Revenue Service of Kenya" />
                </Field>
                <Field label="Country" htmlFor="ac" help="You will only be able to file for accounts resident here.">
                  <CountrySelect id="ac" value={f.country} onChange={(c) => set('country', c)} />
                </Field>
                <Field label="Legal mandate" htmlFor="am">
                  <input id="am" className="in" value={f.mandate} onChange={(e) => set('mandate', e.target.value)} placeholder="Statute or decree that lets you request records" />
                </Field>
                <Field label="Official contact email" htmlFor="ae" help="Must be on a government or court domain.">
                  <input id="ae" className="in" type="email" value={f.contactEmail} onChange={(e) => set('contactEmail', e.target.value)} />
                </Field>
              </div>
              <span className="lbl">Officers who will file warrants</span>
              {f.officers.map((o, i) => (
                <div key={i} className="row">
                  <input
                    className="in grow"
                    style={{ width: 'auto' }}
                    placeholder="Name"
                    aria-label={`Officer ${i + 1} name`}
                    value={o.name}
                    onChange={(e) => set('officers', f.officers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  />
                  <input
                    className="in grow"
                    style={{ width: 'auto' }}
                    placeholder="Title"
                    aria-label={`Officer ${i + 1} title`}
                    value={o.title}
                    onChange={(e) => set('officers', f.officers.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                  />
                </div>
              ))}
              <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => set('officers', [...f.officers, { name: '', title: '' }])}>
                + Add officer
              </button>
            </div>
            <div className="card-f between">
              <span className="small muted">Each officer signs in with their own passkey.</span>
              <button type="submit" className="btn pri" disabled={!ok}>
                Send application to Harbor
              </button>
            </div>
          </form>
        </div>
        <aside className="stack">
          <div className="card card-p stack-s small">
            <span className="lbl">The scope you would get</span>
            {preview ? <p>{scopeSummary(s, preview)}</p> : <p className="muted">Choose a country to see the rules.</p>}
            <p className="muted xs">Set by the operator's profile for {f.country ? countryName(f.country) : 'your country'}. You can't widen it.</p>
          </div>
          <div className="card card-p stack-s small">
            <span className="lbl">What happens next</span>
            <ol className="flow">
              <li><span>Harbor verifies your identity, mandate and officers</span></li>
              <li><span>Harbor proposes you to the custodian council, on-chain</span></li>
              <li><span>2 of 3 custodians vote yes</span></li>
              <li><span>You're accredited; it's on the public log</span></li>
            </ol>
          </div>
        </aside>
      </div>
    </RoleShell>
  );
}

export function Progress({ s, r }: { s: State; r: Requester }) {
  const step = { applied: 1, proposed: 2, accredited: 4, rejected: 0 }[r.status];
  return (
    <div className="card card-p stack">
      <div className="between">
        <div>
          <span className="lbl">Your application</span>
          <h3 style={{ marginTop: 4 }}>{r.name}</h3>
          <span className="small muted">
            {countryName(r.country)} · applied {date(r.appliedAt)}
          </span>
        </div>
        <RequesterTag status={r.status} />
      </div>
      {r.status === 'rejected' ? (
        <Note tone="bad" title="Not accredited">The operator or the council declined this application.</Note>
      ) : (
        <ul className="timeline">
          <li>
            <span className="dot ok" />
            <div className="strong small">Application sent</div>
          </li>
          <li>
            <span className={`dot ${step >= 2 ? 'ok' : 'warn'}`} />
            <div className="strong small">Operator verification</div>
            <div className="xs muted">{step >= 2 ? 'Verified and proposed to the council' : 'Harbor is checking. Open Operator → Authorities & custodians to act.'}</div>
          </li>
          <li>
            <span className={`dot ${step >= 4 ? 'ok' : step === 2 ? 'warn' : ''}`} />
            <div className="strong small row-s">
              Council vote <VoteDots yes={r.approvals.length} no={r.rejections.length} />
            </div>
            <div className="xs muted">{r.approvals.length} of 2 approvals needed</div>
          </li>
          <li>
            <span className={`dot ${step >= 4 ? 'ok' : ''}`} />
            <div className="strong small">Accredited</div>
            <div className="xs muted">{scopeSummary(s, r)}</div>
          </li>
        </ul>
      )}
      <div className="xs muted row-s">
        <Icon name="info" size={13} /> Until accredited, the warrant registry rejects anything you file with RequesterNotAccredited.
      </div>
    </div>
  );
}
