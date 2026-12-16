import { useState } from 'react';
import { Link } from 'react-router-dom';
import { submitKyb, type KybInput } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { money } from '../../lib/format';
import type { Account, ReviewCase } from '../../lib/types';
import { CountrySelect, Field, Icon, Note, PageHead, Tag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function BusinessOnboard() {
  const [f, setF] = useState<KybInput>({
    name: '',
    country: '',
    registrationNumber: '',
    activity: '',
    email: '',
    directors: [''],
    owners: [{ name: '', share: 100, idUploaded: false }],
    startingUsdc: 25000,
  });
  const [done, setDone] = useState<{ account: Account; review: ReviewCase } | null>(null);
  const set = <K extends keyof KybInput>(k: K, v: KybInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const ownersTotal = f.owners.reduce((a, o) => a + (Number(o.share) || 0), 0);
  const ok =
    f.name.trim().length > 2 &&
    !!f.country &&
    f.registrationNumber.trim().length > 2 &&
    f.activity.trim().length > 2 &&
    /.+@.+\..+/.test(f.email) &&
    f.directors.some((d) => d.trim()) &&
    f.owners.every((o) => o.name.trim() && o.share > 0);

  if (done) {
    return (
      <RoleShell role="business">
        <div className="card card-p stack" style={{ maxWidth: 720 }}>
          <Tag tone="warn" icon="clock">
            In review
          </Tag>
          <h1>{done.account.name} is with Harbor's reviewers</h1>
          <p className="muted">
            Every business account gets a human review: registration, directors, beneficial owners and screening. You can't wrap or pay until it's
            approved. {done.review.note}
          </p>
          <div className="row">
            <Link className="btn pri" to="/operator/onboarding">
              Open as operator to review it
            </Link>
            <Link className="btn sec" to="/business">
              Go to the payroll screen
            </Link>
          </div>
        </div>
      </RoleShell>
    );
  }

  return (
    <RoleShell role="business">
      <PageHead
        title="Open a business account"
        sub="KYB with Harbor. Pay staff and suppliers in any country without publishing salaries on a public ledger."
      />
      <div className="split">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) setDone(submitKyb({ ...f, directors: f.directors.filter((d) => d.trim()) }));
          }}
        >
          <section className="card">
            <div className="card-h">
              <h3>1 · Company</h3>
            </div>
            <div className="card-b grid2">
              <Field label="Legal name" htmlFor="bn">
                <input id="bn" className="in" value={f.name} onChange={(e) => set('name', e.target.value)} />
              </Field>
              <Field label="Country of registration" htmlFor="bc">
                <CountrySelect id="bc" value={f.country} onChange={(c) => set('country', c)} />
              </Field>
              <Field label="Registration number" htmlFor="br">
                <input id="br" className="in mono" value={f.registrationNumber} onChange={(e) => set('registrationNumber', e.target.value)} />
              </Field>
              <Field label="Contact email" htmlFor="be">
                <input id="be" className="in" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} />
              </Field>
              <div style={{ gridColumn: '1 / -1' }}>
                <Field label="What the business does and who it pays" htmlFor="ba">
                  <input id="ba" className="in" value={f.activity} onChange={(e) => set('activity', e.target.value)} placeholder="e.g. Software services · pays 12 contractors in 5 countries" />
                </Field>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="card-h">
              <h3>2 · People</h3>
              <span className="xs muted">Everyone listed is screened against sanctions lists</span>
            </div>
            <div className="card-b stack">
              <span className="lbl">Directors</span>
              {f.directors.map((d, i) => (
                <div key={i} className="row">
                  <input
                    className="in grow"
                    aria-label={`Director ${i + 1}`}
                    value={d}
                    onChange={(e) => set('directors', f.directors.map((x, j) => (j === i ? e.target.value : x)))}
                    placeholder="Full name"
                    style={{ width: 'auto' }}
                  />
                  {f.directors.length > 1 && (
                    <button type="button" className="btn sec sm" onClick={() => set('directors', f.directors.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => set('directors', [...f.directors, ''])}>
                + Add director
              </button>

              <span className="lbl" style={{ marginTop: 8 }}>
                Beneficial owners (25% or more)
              </span>
              {f.owners.map((o, i) => (
                <div key={i} className="row">
                  <input
                    className="in grow"
                    aria-label={`Owner ${i + 1} name`}
                    value={o.name}
                    placeholder="Full name"
                    style={{ width: 'auto' }}
                    onChange={(e) => set('owners', f.owners.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  />
                  <input
                    className="in num"
                    aria-label={`Owner ${i + 1} share`}
                    style={{ width: 90 }}
                    value={o.share}
                    onChange={(e) => set('owners', f.owners.map((x, j) => (j === i ? { ...x, share: Number(e.target.value.replace(/\D/g, '')) || 0 } : x)))}
                  />
                  <span className="muted">%</span>
                  <label className="check small">
                    <input
                      type="checkbox"
                      checked={o.idUploaded}
                      onChange={(e) => set('owners', f.owners.map((x, j) => (j === i ? { ...x, idUploaded: e.target.checked } : x)))}
                    />
                    ID uploaded
                  </label>
                  {f.owners.length > 1 && (
                    <button type="button" className="btn sec sm" onClick={() => set('owners', f.owners.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <div className="between">
                <button type="button" className="btn ghost sm" onClick={() => set('owners', [...f.owners, { name: '', share: 25, idUploaded: false }])}>
                  + Add owner
                </button>
                <span className={`xs ${ownersTotal > 100 ? '' : 'muted'}`} style={{ color: ownersTotal > 100 ? '#991b1b' : undefined }}>
                  Declared: {ownersTotal}%
                </span>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="card-h">
              <h3>3 · Funding</h3>
            </div>
            <div className="card-b stack">
              <Field
                label="Public USDC you'll bring (demo)"
                htmlFor="bf"
                help="Arrives as ordinary USDC from your bank via an anchor or from an exchange. You wrap it into confidential USDC once approved."
              >
                <input id="bf" className="in num" value={f.startingUsdc} onChange={(e) => set('startingUsdc', Number(e.target.value.replace(/\D/g, '')) || 0)} />
              </Field>
            </div>
          </section>

          <button className="btn pri" disabled={!ok} type="submit">
            Submit for review
          </button>
        </form>

        <aside className="stack">
          <div className="card card-p stack-s small">
            <span className="lbl">What Harbor checks</span>
            <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li>The company exists in its registry {f.country && `(${countryName(f.country)})`}</li>
              <li>Directors and every owner of 25% or more, each with an ID</li>
              <li>Sanctions and adverse-media screening on all of them</li>
              <li>The stated activity matches the expected payment pattern</li>
            </ul>
          </div>
          <Note tone="info" title="Always a human">
            Personal accounts with clean checks are approved by rules. Business accounts never are: a reviewer at Harbor signs off on each one.
          </Note>
          <div className="card card-p stack-s small">
            <span className="lbl">After approval</span>
            <p className="muted">
              <Icon name="check" size={14} /> Wrap {money(f.startingUsdc)} into confidential USDC
              <br />
              <Icon name="check" size={14} /> Pay verified accounts anywhere; amounts encrypted
              <br />
              <Icon name="check" size={14} /> Payments to deny-listed accounts fail on-chain
            </p>
          </div>
        </aside>
      </div>
    </RoleShell>
  );
}
