import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { profileFor, submitKyc, upgradeTier, useStore, type KycInput } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { money, short } from '../../lib/format';
import type { Account, ReviewCase } from '../../lib/types';
import { CountrySelect, Field, Icon, Note, Tag } from '../../ui/kit';
import { ChainPanel, ChainRow, PhoneShell } from '../../ui/shell';
import { useHolder } from './common';

const STEP_NAMES = ['Welcome', 'About you', 'ID document', 'Selfie', 'Address', 'Passkey'];

export default function HolderOnboard() {
  const [params] = useSearchParams();
  if (params.get('upgrade')) return <Upgrade />;
  return <SignUp />;
}

function SignUp() {
  const s = useStore();
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [f, setF] = useState<KycInput>({
    name: '',
    email: '',
    country: '',
    dob: '',
    document: 'passport',
    documentNumber: '',
    liveness: false,
    address: '',
  });
  const [uploaded, setUploaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const [consent, setConsent] = useState({ terms: false, access: false });
  const [result, setResult] = useState<{ account: Account; review: ReviewCase } | null>(null);
  const set = <K extends keyof KycInput>(k: K, v: KycInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const profile = f.country ? profileFor(s, f.country) : null;

  useEffect(() => {
    if (!checking) return;
    const t = setTimeout(() => {
      setChecking(false);
      set('liveness', true);
    }, 1600);
    return () => clearTimeout(t);
  }, [checking]);

  const canNext = [
    true,
    f.name.trim().length > 2 && /.+@.+\..+/.test(f.email) && !!f.country && !!f.dob,
    f.documentNumber.trim().length >= 5 && uploaded,
    f.liveness,
    true,
    consent.terms && consent.access,
  ][step];

  function finish() {
    setResult(submitKyc({ ...f, address: f.address?.trim() || undefined }));
  }

  const side = (
    <>
      <div className="card card-p stack">
        <span className="lbl">
          Step {Math.min(step + 1, 6)} of 6 · {STEP_NAMES[Math.min(step, 5)]}
        </span>
        <h2>Sign-up is KYC with the operator</h2>
        <p className="muted small">
          Harbor is the licensed operator in this demo. It checks who you are once. Your identity stays with Harbor, encrypted. The chain only
          learns that your address is verified.
        </p>
        <table className="t">
          <thead>
            <tr>
              <th>Check</th>
              <th>How</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>ID document</th>
              <td>Passport, national ID, driver's licence or residence permit from any country</td>
            </tr>
            <tr>
              <th>Liveness</th>
              <td>Selfie video matched to the document photo</td>
            </tr>
            <tr>
              <th>Screening</th>
              <td>Sanctions and politically-exposed-person lists</td>
            </tr>
            <tr>
              <th>Address</th>
              <td>Optional. Without it you get basic limits</td>
            </tr>
          </tbody>
        </table>
        <Note tone="info" title="Try a screening hit">
          Sign up as <strong>Viktor Orlov</strong> to see a sanctions possible-match go to a human reviewer instead of being approved by rules.
          Then approve or reject it under Operator → KYC / KYB reviews.
        </Note>
      </div>
      <ChainPanel title="What goes on Stellar when you sign up">
        <ChainRow k="Your address" v="G… (new, from your passkey)" />
        <ChainRow k="Allow list" v="verified = true" />
        <ChainRow k="Auditor key" v="bound · 2-of-3 threshold" />
        <hr />
        <div className="row-k">Never on-chain: your name, ID, selfie, address or email.</div>
      </ChainPanel>
    </>
  );

  if (result) {
    const ok = result.account.review === 'approved';
    return (
      <PhoneShell side={side} nav={false}>
        <div className="stack" style={{ paddingTop: 24 }}>
          <span className="role-icon" style={{ background: ok ? 'var(--teal-bg)' : 'var(--amber-bg)', color: ok ? 'var(--teal-d)' : 'var(--amber)' }}>
            <Icon name={ok ? 'check' : 'clock'} size={22} />
          </span>
          <h2>{ok ? 'Your account is ready' : "We're checking your details"}</h2>
          {ok ? (
            <p className="muted">
              Approved by Harbor's rules in seconds: document, selfie and screening all clear.{' '}
              {result.account.tier === 'basic'
                ? `Basic verification: you can send up to ${money(profileFor(s, result.account.country).kycLimits.basicMonthlyUsd)} a month.`
                : 'Full verification: no monthly limit.'}
            </p>
          ) : (
            <p className="muted">{result.review.note} You'll get an email when a reviewer decides.</p>
          )}
          <div className="card card-p stack-s">
            <span className="lbl">Your Stellar address</span>
            <span className="mono break">{result.account.id}</span>
            <div className="row-s">
              <Tag tone={ok ? 'ok' : 'warn'}>{ok ? 'Verified' : 'In review'}</Tag>
              <Tag>{countryName(result.account.country)}</Tag>
              <Tag>{profileFor(s, result.account.country).name}</Tag>
            </div>
          </div>
          <button className="btn pri block" onClick={() => nav('/holder')}>
            Go to my account
          </button>
        </div>
      </PhoneShell>
    );
  }

  return (
    <PhoneShell side={side} nav={false}>
      <div className="steps" aria-hidden="true">
        {STEP_NAMES.map((_, i) => (
          <span key={i} className={i <= step ? 'done' : ''} />
        ))}
      </div>

      {step === 0 && (
        <div className="stack">
          <h2>Open a private dollar account</h2>
          <p className="muted">Hold, send and receive USDC on Stellar. Your balance and every amount are encrypted.</p>
          <div className="card card-p stack-s small">
            <div className="row-s">
              <Icon name="lock" size={16} color="#0F766E" /> <strong>Who can see your money</strong>
            </div>
            <div>You, and the people you pay or who pay you (only that payment).</div>
            <div className="row-s" style={{ marginTop: 8 }}>
              <Icon name="eye" size={16} color="#8A3B0C" /> <strong>Who can't</strong>
            </div>
            <div>Everyone else, including Harbor. Not even Harbor's staff can read your balance.</div>
            <div className="row-s" style={{ marginTop: 8 }}>
              <Icon name="scale" size={16} color="#1E40AF" /> <strong>The one exception</strong>
            </div>
            <div>
              An accredited authority with a warrant for your account and a date range, approved by 2 of 3 custodians. You'll be told, and you'll
              see what they got.
            </div>
          </div>
          <p className="small muted">Available in every country. Takes about 3 minutes. Have your ID ready.</p>
        </div>
      )}

      {step === 1 && (
        <div className="stack">
          <h2>About you</h2>
          <Field label="Country you live in" htmlFor="country" help="This sets which authorities could ever ask about you, and the rules they must follow.">
            <CountrySelect id="country" value={f.country} onChange={(c) => set('country', c)} />
          </Field>
          {profile && (
            <div className="note info small">
              <Icon name="globe" />
              <div>
                <strong>{profile.name}</strong> applies.{' '}
                {profile.countries === 'all-others' ? 'No local template yet, so the global baseline rules apply. ' : ''}
                Only {countryName(f.country)}'s accredited authorities can file warrants about you, for at most{' '}
                {profile.rules.tax.maxWindowDays} days at a time for tax.
              </div>
            </div>
          )}
          <Field label="Full legal name" htmlFor="name" help="As it appears on your ID.">
            <input id="name" className="in" value={f.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" />
          </Field>
          <Field label="Date of birth" htmlFor="dob">
            <input id="dob" className="in" type="date" value={f.dob} max="2008-12-31" onChange={(e) => set('dob', e.target.value)} />
          </Field>
          <Field label="Email" htmlFor="email" help="For review results and access notices.">
            <input id="email" className="in" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} autoComplete="email" />
          </Field>
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          <h2>Your ID document</h2>
          <fieldset className="stack-s" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="lbl" style={{ marginBottom: 6 }}>
              Document type
            </legend>
            {(
              [
                ['passport', 'Passport'],
                ['national_id', 'National ID card'],
                ['drivers_licence', "Driver's licence"],
                ['residence_permit', 'Residence permit'],
              ] as const
            ).map(([v, l]) => (
              <label key={v} className="choice">
                <input type="radio" name="doc" checked={f.document === v} onChange={() => set('document', v)} />
                <span>{l}</span>
              </label>
            ))}
          </fieldset>
          <Field label="Document number" htmlFor="docno">
            <input id="docno" className="in mono" value={f.documentNumber} onChange={(e) => set('documentNumber', e.target.value.toUpperCase())} />
          </Field>
          <button type="button" className={`btn ${uploaded ? 'sec' : 'pri'} block`} onClick={() => setUploaded(true)}>
            <Icon name={uploaded ? 'check' : 'scan'} /> {uploaded ? 'Photo of document added' : 'Take a photo of the document'}
          </button>
          <p className="xs muted">Demo: no photo is taken or stored.</p>
        </div>
      )}

      {step === 3 && (
        <div className="stack">
          <h2>Selfie check</h2>
          <p className="muted">Look at the camera and turn your head slowly. We match your face to your document photo.</p>
          <div
            className="card"
            style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', background: f.liveness ? 'var(--teal-bg)' : 'var(--soft)' }}
          >
            {f.liveness ? (
              <div className="stack-s" style={{ alignItems: 'center', color: 'var(--teal-d)' }}>
                <Icon name="check" size={40} />
                <strong>Liveness passed</strong>
              </div>
            ) : checking ? (
              <div className="stack-s" style={{ alignItems: 'center' }}>
                <Icon name="scan" size={40} />
                <span className="muted">Checking…</span>
              </div>
            ) : (
              <Icon name="user" size={56} color="#8A95A5" />
            )}
          </div>
          {!f.liveness && (
            <button type="button" className="btn pri block" disabled={checking} onClick={() => setChecking(true)}>
              {checking ? 'Checking…' : 'Start selfie check'}
            </button>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="stack">
          <h2>Proof of address</h2>
          <p className="muted">Optional now. You can add it later.</p>
          <div className="grid2" style={{ gap: 8 }}>
            <div className="card card-p stack-s small">
              <strong>Basic</strong>
              <span className="muted">No address</span>
              <span>Send up to {money(profile?.kycLimits.basicMonthlyUsd ?? 1000)} a month</span>
            </div>
            <div className="card card-p stack-s small" style={{ borderColor: 'var(--teal)' }}>
              <strong>Full</strong>
              <span className="muted">With address</span>
              <span>No monthly limit</span>
            </div>
          </div>
          <Field label="Home address" htmlFor="addr" help="Matched against a utility bill or bank letter.">
            <textarea id="addr" className="in" value={f.address} onChange={(e) => set('address', e.target.value)} />
          </Field>
        </div>
      )}

      {step === 5 && (
        <div className="stack">
          <h2>Create your passkey</h2>
          <p className="muted">
            Your passkey is your key. It lives on this phone (and syncs to your other devices). No seed phrase. Harbor never holds it.
          </p>
          <label className="check small">
            <input type="checkbox" checked={consent.terms} onChange={(e) => setConsent((c) => ({ ...c, terms: e.target.checked }))} />
            <span>I agree to Harbor's terms and its identity checks.</span>
          </label>
          <label className="check small">
            <input type="checkbox" checked={consent.access} onChange={(e) => setConsent((c) => ({ ...c, access: e.target.checked }))} />
            <span>
              I understand my account is bound to an auditor key split between 3 custodians. 2 of them can approve a warrant for one date range;
              I'll be told when that happens.
            </span>
          </label>
        </div>
      )}

      <div className="row" style={{ marginTop: 'auto' }}>
        {step > 0 && (
          <button type="button" className="btn sec" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        {step < 5 ? (
          <button type="button" className="btn pri grow" disabled={!canNext} onClick={() => setStep(step + 1)}>
            {step === 0 ? 'Start' : step === 4 && !f.address?.trim() ? 'Skip for now' : 'Continue'}
          </button>
        ) : (
          <button type="button" className="btn pri grow" disabled={!canNext} onClick={finish}>
            <Icon name="fingerprint" /> Create passkey and open account
          </button>
        )}
      </div>
      {step === 0 && (
        <p className="xs muted" style={{ textAlign: 'center' }}>
          Already have an account? Pick it from “Signed in as” above, or <Link to="/holder/recover">recover it on this phone</Link>.
        </p>
      )}
    </PhoneShell>
  );
}

function Upgrade() {
  const { me } = useHolder();
  const nav = useNavigate();
  const [addr, setAddr] = useState('');
  if (!me) return null;
  return (
    <PhoneShell
      nav={false}
      side={
        <div className="card card-p stack">
          <h3>Basic → full verification</h3>
          <p className="muted small">A proof of address removes the monthly sending limit. Nothing about this goes on-chain.</p>
        </div>
      }
    >
      <h2>Add proof of address</h2>
      <p className="muted small">
        {me.name} · {short(me.id)}
      </p>
      <Field label="Home address" htmlFor="addr2">
        <textarea id="addr2" className="in" value={addr} onChange={(e) => setAddr(e.target.value)} />
      </Field>
      <button
        className="btn pri block"
        disabled={addr.trim().length < 8}
        onClick={() => {
          upgradeTier(me.id, addr.trim());
          nav('/holder');
        }}
      >
        Upload bill and verify
      </button>
    </PhoneShell>
  );
}
