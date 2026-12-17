import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, forgetPasskey, rememberedPasskey, signIn } from '../../lib/client';
import { AuthFrame } from '../../ui/shell';
import { Btn, ErrorNote, Lnk, Note, TextField, onSubmit, useAction } from '../../ui/kit';

const closed = (e: unknown) => ((e as { cause?: { name?: string } })?.cause?.name ?? (e as Error)?.name) === 'NotAllowedError';

/** A path inside the app, never another site. */
const safeNext = (next: string | null) => (next && /^\/(?![/\\])/.test(next) ? next : '/home');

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
    await signIn(by);
    // Drop what was cached while signed out, including "no one is signed in":
    // the next page must ask afresh, or it bounces straight back here.
    qc.clear();
    nav(safeNext(params.get('next')), { replace: true });
  });
  const first = known?.name.split(/\s+/)[0];
  const problem = !go.error ? null : closed(go.error)
    ? <Note tone="warn" title="You are not signed in yet">The passkey prompt was closed, or this device does not have the passkey{known ? '' : ' for that email'}. Nothing else happened.</Note>
    : go.error instanceof ApiError && go.error.status === 401 && known
      ? <Note tone="warn" title="This passkey is no longer known here">Sign in with your email instead.</Note>
      : <ErrorNote error={go.error} />;

  return (
    <AuthFrame aside="Signing in never shows your balance to us">
      {known ? (
        <>
          <h1>Welcome back, {first}</h1>
          <p className="sub">Use the fingerprint, face or screen lock on this device.</p>
          {problem}
          <Btn kind="pri" wide icon="finger" busy={go.busy} onClick={() => go.run({})}>{go.busy ? 'Waiting for your device…' : `Continue as ${known.name}`}</Btn>
          <Lnk onClick={() => { if (go.busy) return; forgetPasskey(); setKnown(null); go.setError(null); }}>Use a different account</Lnk>
        </>
      ) : (
        <>
          <h1>Sign in</h1>
          <p className="sub">Enter your email. Then your device will ask for your passkey.</p>
          {problem}
          <form onSubmit={onSubmit(() => go.run({ email: email.trim() }))}>
            <TextField label="Email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={setEmail} required autoFocus />
            <Btn kind="pri" wide submit busy={go.busy}>{go.busy ? 'Waiting for your device…' : 'Continue'}</Btn>
          </form>
        </>
      )}
      <details>
        <summary>My passkey is not on this device</summary>
        <p>Passkeys saved to your phone or computer account appear on every device signed in to it. Sign in there first, or choose “use a phone” in your device’s prompt. If the passkey lived on one device that is gone, the account cannot be opened again.</p>
      </details>
      <p className="alt">New here? <Lnk to="/signup">Create an account</Lnk>. Invited by an organization? Open the link in that email.</p>
    </AuthFrame>
  );
}
