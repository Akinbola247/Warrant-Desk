import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { sendEmailCode, signUp } from '../../lib/client';
import { AuthFrame } from '../../ui/shell';
import { ErrorNote, Field, Icon, Spinner, useAction } from '../../ui/kit';

export default function SignUp() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);

  const send = useAction(async () => {
    await sendEmailCode(email.trim());
    setSent(true);
  });
  const create = useAction(async () => {
    await signUp({ name: name.trim(), email: email.trim(), code: code.trim() });
    // Drop what was cached while signed out, including "no one is signed in":
    // the next page must ask afresh, or it bounces straight back here.
    qc.clear();
    nav('/home', { replace: true });
  });

  return (
    <AuthFrame>
      <div className="stack-s">
        <div className="row-s xs muted" style={{ justifyContent: 'space-between' }}>
          <span>Step {sent ? 2 : 1} of 2 · {sent ? 'Create your passkey' : 'Your details'}</span>
        </div>
        <div className="steps" aria-hidden><span className="done" /><span className={sent ? 'done' : ''} /></div>
      </div>
      <div>
        <h1>{sent ? 'Check your email' : 'Open an account'}</h1>
        <p className="lead">
          {sent ? <>We sent a six-digit code to <b>{email}</b>. It is valid for 10 minutes.</> : 'A smart account on Stellar, controlled by a passkey on your device. Your balance is confidential.'}
        </p>
      </div>
      {!sent ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            send.run();
          }}
        >
          <Field label="Full legal name" htmlFor="name" help="Shown on your account. Self does not record or check this name.">
            <input id="name" className="in" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoFocus />
          </Field>
          <Field label="Email" htmlFor="email">
            <input id="email" className="in" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <button className="btn pri lg block" disabled={send.busy || name.trim().length < 2 || !/^\S+@\S+\.\S+$/.test(email.trim())}>
            {send.busy && <Spinner />}{send.busy ? 'Sending…' : 'Continue'}
          </button>
          <ErrorNote error={send.error} />
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            create.run();
          }}
        >
          <Field label="Code" htmlFor="code">
            <input
              id="code"
              className="in code-in"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              required
              autoFocus
            />
          </Field>
          <div className="passkey-hint">
            <Icon name="fingerprint" size={16} />
            <span>Next, your device asks to create a passkey for Warrant Desk. On Home you confirm it again to turn on private payments. It never leaves your device or password manager.</span>
          </div>
          <button className="btn pri lg block" disabled={create.busy || code.length !== 6}>
            {create.busy ? <Spinner /> : <Icon name="fingerprint" size={18} />}{create.busy ? 'Creating your passkey…' : 'Create passkey and account'}
          </button>
          <ErrorNote error={create.error} />
          <div className="row-s small">
            <button type="button" className="linkbtn" onClick={() => { setSent(false); setCode(''); }}>Use a different email</button>
            <span className="muted">·</span>
            <button type="button" className="linkbtn" disabled={send.busy} onClick={() => send.run()}>Send a new code</button>
          </div>
        </form>
      )}
      <p className="small muted">Already have an account? <Link to="/signin">Sign in</Link></p>
    </AuthFrame>
  );
}
