/**
 * A prompt for accounts that were created before private payments turned on
 * with the account. It appears on any signed-in page until the holder
 * publishes the encryption key, or asks to be reminded on the next visit.
 */
import { useEffect, useRef, useState } from 'react';
import { type AccountRow, chain } from '../lib/client';
import { usdc } from '../lib/format';
import { useCouncil, useDenyList, useMe } from '../lib/queries';
import { type Activation, PAYMENTS_OPEN, activatePayments, notePaymentsOpen, onChainAccount } from '../lib/wallet';
import { Dialog, ErrorNote, Icon, Spinner, useAction } from './kit';

const LATER = 'wd_activate_later';

function postponed(): boolean {
  try {
    return sessionStorage.getItem(LATER) === '1';
  } catch {
    return false;
  }
}

function postpone() {
  try {
    sessionStorage.setItem(LATER, '1');
  } catch {
    // Private mode: the prompt returns on the next page.
  }
}

/** Accounts this person created and can still open, personal account first. */
export function accountsNeedingPayments(accounts: AccountRow[], passkeyIds: string[], skip: Set<string>, denied: Set<string>): AccountRow[] {
  const personal = accounts.filter((a) => a.org_id === null);
  const rest = accounts.filter((a) => a.org_id !== null);
  return [...personal, ...rest].filter((a) =>
    a.status === 'deployed'
    && !a.rules
    && passkeyIds.includes(a.credential_id)
    && !skip.has(a.address)
    && !denied.has(a.address));
}

function Steps({ steps, done }: { steps: string[]; done: boolean }) {
  if (!steps.length) return null;
  return (
    <ul className="progress-list">
      {steps.map((s, i) => {
        const ok = i < steps.length - 1 || done;
        return <li key={i}>{ok ? <Icon name="checkCircle" size={15} color="var(--brand)" /> : <Spinner />} {s}</li>;
      })}
    </ul>
  );
}

export function ActivatePrompt() {
  const me = useMe().data;
  const council = useCouncil();
  const deny = useDenyList();
  const [target, setTarget] = useState<AccountRow | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const [done, setDone] = useState<Activation | null>(null);
  const [look, setLook] = useState(0);
  const knownOpen = useRef(new Set<string>());
  const showing = useRef(false);
  const busy = useRef(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const address = (event as CustomEvent<string>).detail;
      knownOpen.current.add(address);
      if (busy.current) return;
      setTarget((current) => (current?.address === address ? null : current));
    };
    window.addEventListener(PAYMENTS_OPEN, onOpen);
    return () => window.removeEventListener(PAYMENTS_OPEN, onOpen);
  }, []);

  useEffect(() => {
    if (!target) showing.current = false;
  }, [target]);

  useEffect(() => {
    if (!me || !council.data?.auditorKey || deny.isLoading || busy.current || showing.current || postponed()) return;
    const passkeys = me.passkeys.map((p) => p.credential_id);
    const denied = new Set((deny.data?.accounts ?? []).map((d) => d.account));
    const candidates = accountsNeedingPayments(me.accounts, passkeys, knownOpen.current, denied);
    let cancel = false;
    void (async () => {
      for (const account of candidates) {
        const row = await onChainAccount(account.address);
        if (cancel || busy.current || showing.current) return;
        if (row) {
          knownOpen.current.add(account.address);
          continue;
        }
        showing.current = true;
        setDone(null);
        setSteps([]);
        setTarget(account);
        return;
      }
      if (!cancel) setTarget(null);
    })();
    return () => { cancel = true; };
  }, [me, council.data?.auditorKey, deny.isLoading, deny.data, look]);

  const activate = useAction(async () => {
    if (!target) return;
    busy.current = true;
    setSteps([]);
    setDone(null);
    let result: Activation | null = null;
    try {
      result = await activatePayments(target, (s) => setSteps((p) => [...p, s]));
      knownOpen.current.add(target.address);
      notePaymentsOpen(target.address);
      setSteps([]);
      setDone(result);
    } finally {
      busy.current = false;
      if (!result) setSteps([]);
    }
  });

  if (!target) return null;

  const close = () => {
    if (activate.busy) return;
    const finished = Boolean(done);
    if (!finished) postpone();
    showing.current = false;
    setTarget(null);
    setDone(null);
    setSteps([]);
    if (finished) setLook((n) => n + 1);
  };

  return (
    <Dialog
      title={done ? 'Private payments are on' : 'Receive private payments'}
      sub={done ? target.label : `${target.label} cannot be paid privately yet.`}
      icon={done ? 'checkCircle' : 'lock'}
      tone={done ? 'ok' : 'brand'}
      onClose={close}
      footer={done ? (
        <button className="btn pri" type="button" onClick={close} autoFocus>Done</button>
      ) : (
        <>
          <button className="btn sec" type="button" onClick={close} disabled={activate.busy}>Not now</button>
          <button className="btn pri" type="button" onClick={() => activate.run()} disabled={activate.busy} autoFocus>
            {activate.busy ? <Spinner /> : <Icon name="fingerprint" size={16} />}
            {activate.busy ? 'Turning on…' : 'Turn on private payments'}
          </button>
        </>
      )}
    >
      {done ? (
        <p style={{ margin: 0 }}>
          {done.funded > 0n
            ? `${usdc(done.funded)} is ready to send, and other people can pay this account.`
            : 'Other people can pay this account. The amount stays encrypted.'}
        </p>
      ) : (
        <p style={{ margin: 0 }}>
          {chain.network === 'testnet'
            ? 'Confirm your passkey a few times. The first publishes the key a payment is encrypted to, so this account can receive. Then 10 test USDC is added so you can send one too.'
            : 'Confirm your passkey once. That publishes the key a payment is encrypted to, so this account can receive before it holds any USDC.'}
        </p>
      )}
      <Steps steps={steps} done={!activate.busy && !activate.error} />
      <ErrorNote error={activate.error} />
    </Dialog>
  );
}
