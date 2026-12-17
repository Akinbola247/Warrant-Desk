import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, type SignUpStart, finishSignUp, sendEmailCode, startSignUp } from '../../lib/client';
import { AuthFrame } from '../../ui/shell';
import { Btn, Checks, ErrorNote, Lnk, Note, TextField, onSubmit, toast, useAction } from '../../ui/kit';

const STEPS = ['Your details', 'Email code', 'Passkey'];
const closed = (e: unknown) => ((e as { cause?: { name?: string } })?.cause?.name ?? (e as Error)?.name) === 'NotAllowedError';

export default function SignUp() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState(0);
  const [begun, setBegun] = useState<SignUpStart | null>(null);

  const send = useAction(async (again?: boolean) => {
    await sendEmailCode(email.trim());
    setCode('');
    setStep(1);
    if (again) toast('A new code is on its way');
  });
  const check = useAction(async () => {
    setBegun(await startSignUp({ name: name.trim(), email: email.trim(), code }));
    setStep(2);
  });
  const create = useAction(async () => {
    await finishSignUp(begun!);
    // Drop what was cached while signed out, including "no one is signed in":
    // the next page must ask afresh, or it bounces straight back here.
    qc.clear();
    nav('/home', { replace: true });
  });
  const restart = () => {
    setStep(0);
    setCode('');
    setBegun(null);
    for (const a of [send, check, create]) a.setError(null);
  };
  const status = (e: unknown) => (e instanceof ApiError ? e.status : undefined);
  const taken = status(check.error) === 409;
  const badCode = check.error && !taken && [400, 401].includes(status(check.error) ?? 0);

  return (
    <AuthFrame aside="What you are signing up for">
      <ol className="mini" aria-label={`Step ${step + 1} of 3`}>{STEPS.map((s, i) => <li key={s} className={i < step ? 'done' : i === step ? 'now' : ''}>{s}</li>)}</ol>
      {step === 0 && (
        <>
          <h1>Create your account</h1>
          <p className="sub">It takes about a minute. No password needed.</p>
          <form onSubmit={onSubmit(() => send.run())}>
            <TextField label="Full legal name" help="As on your passport or ID card. You can correct it until you verify your identity." autoComplete="name" placeholder="Ada Morris" value={name} onChange={setName} required autoFocus />
            <TextField label="Email" help="For sign-in codes and notices about your account." type="email" autoComplete="email" placeholder="ada@example.com" value={email} onChange={setEmail} required />
            <ErrorNote error={send.error} />
            <Btn kind="pri" wide submit busy={send.busy} disabled={name.trim().length < 2 || !/^\S+@\S+\.\S+$/.test(email.trim())}>{send.busy ? 'Sending…' : 'Send me a code'}</Btn>
          </form>
          <p className="alt">Already have an account? <Lnk to="/signin">Sign in</Lnk></p>
        </>
      )}
      {step === 1 && (
        <>
          <h1>Check your email</h1>
          <p className="sub">We sent a 6-digit code to {email.trim()}. It works for 10 minutes.</p>
          {taken ? (
            <Note tone="info" title="This email already has an account" action={<Btn sm kind="pri" to="/signin">Sign in</Btn>}>Sign in instead, or use a different email.</Note>
          ) : (
            <form onSubmit={onSubmit(() => check.run())}>
              <TextField
                label="Code" mode="numeric" mono autoComplete="one-time-code" placeholder="000000" max={6} value={code} onChange={(v) => { setCode(v.replace(/\D/g, '')); check.setError(null); }} required autoFocus
                error={badCode ? 'That code is not right, or it has run out. Check the latest email, or ask for a new code.' : undefined}
              />
              {!badCode && <ErrorNote error={check.error} />}
              <Btn kind="pri" wide submit busy={check.busy} disabled={code.length !== 6}>Continue</Btn>
            </form>
          )}
          <ErrorNote error={send.error} />
          <p className="alt">{!taken && <><Lnk onClick={() => !send.busy && send.run(true)}>Send a new code</Lnk> · </>}<Lnk onClick={restart}>Use a different email</Lnk></p>
        </>
      )}
      {step === 2 && (
        <>
          <h1>Create your passkey</h1>
          <p className="sub">A passkey is the fingerprint, face or screen lock you already use on this device. It replaces a password and signs your payments.</p>
          <Checks items={[
            ['ok', 'Save it to your phone or computer account', 'Choose iCloud Keychain, Google Password Manager or similar when asked. It then works on all your devices.'],
            ['warn', 'Nobody can reset it for you', 'If you keep it on one device and lose that device, the account cannot be opened again.'],
          ]} />
          {create.error != null && (closed(create.error)
            ? <Note tone="warn" title="The passkey prompt was closed">No account was made yet. Try again when you are ready.</Note>
            : <><ErrorNote error={create.error} /><p className="alt"><Lnk onClick={restart}>Start again with a new code</Lnk></p></>)}
          <Btn kind="pri" wide icon="finger" busy={create.busy} onClick={() => create.run()}>{create.busy ? 'Creating your account…' : 'Create passkey'}</Btn>
        </>
      )}
    </AuthFrame>
  );
}
