import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { forgetPasskey, rememberedPasskey, signIn } from '../../lib/client';
import { AuthFrame } from '../../ui/shell';
import { ErrorNote, Field, Icon, Spinner, useAction } from '../../ui/kit';

/**
 * Sign-in names the person's passkey up front, so the device asks for a
 * fingerprint or face and nothing else. On a device that has signed in before
 * it already knows whose passkey; on a new one the person types their email.
 */
export default function SignIn() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const [known, setKnown] = useState(rememberedPasskey);
  const [email, setEmail] = useState('');
  const go = useAction(async (by: { email?: string }) => {
    try {
      await signIn(by);
    } catch (e) {
      // Cancelled, timed out, or the passkey is not on this device: the
      // browser does not say which, so say what to do in each case.
      const name = (e as { name?: string; cause?: { name?: string } }).cause?.name ?? (e as { name?: string }).name;
      if (name === 'NotAllowedError') {
        throw new Error(
          known && !by.email
            ? `Sign-in was cancelled, or this device does not have ${known.name}'s passkey. Try again, or sign in with your email.`
            : 'Sign-in was cancelled, or no passkey for that email is on this device. Check the email and try again, or use the phone or security key you created your passkey on.',
        );
      }
      throw e;
    }
    // Drop what was cached while signed out, including "no one is signed in":
    // the next page must ask afresh, or it bounces straight back here.
    qc.clear();
    const next = params.get('next');
    nav(next && next.startsWith('/') ? next : '/home', { replace: true });
  });
  const button = (label: string) => (
    <button type="submit" className="btn pri lg block" disabled={go.busy}>
      {go.busy ? <Spinner /> : <Icon name="fingerprint" size={18} />}
      {go.busy ? 'Waiting for your fingerprint or face…' : label}
    </button>
  );

  return (
    <AuthFrame>
      <div>
        <h1>Sign in</h1>
        <p className="lead">
          {known ? <>Welcome back, {known.name}. Confirm it is you with this device.</> : 'Welcome back. Enter your email and confirm it is you with this device.'}
        </p>
      </div>
      {known ? (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            go.run({});
          }}
        >
          {button(`Continue as ${known.name}`)}
          <p className="small muted" style={{ marginTop: 12 }}>
            Not {known.name}?{' '}
            <button
              type="button"
              className="linkbtn"
              disabled={go.busy}
              onClick={() => {
                forgetPasskey();
                setKnown(null);
              }}
            >
              Sign in as someone else
            </button>
          </p>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            go.run({ email });
          }}
        >
          <Field label="Email" htmlFor="email">
            <input
              id="email"
              className="in"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
          </Field>
          {button('Continue')}
        </form>
      )}
      <ErrorNote error={go.error} />
      <div className="passkey-hint">
        <Icon name="key" size={16} />
        <span>Your phone, laptop or security key confirms it is you with your fingerprint, face or PIN. There is no password, so there is nothing to phish.</span>
      </div>
      <p className="small muted">
        New here? <Link to="/signup">Open an account</Link>. Invited by your organization? Use the link in the invitation email.
      </p>
    </AuthFrame>
  );
}
