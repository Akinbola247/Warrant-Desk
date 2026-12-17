/**
 * A prompt for accounts that were created before private payments turned on
 * with the account. It appears on any signed-in page until the holder
 * publishes the encryption key, or asks to be reminded on the next visit.
 *
 * Once signing finishes, that account is remembered for the rest of the
 * browser session. A chain read can still come back empty for a moment, and
 * the passkey sheet can hand a click back to the page; neither is allowed to
 * open this dialog again.
 */
import { useEffect, useRef, useState } from 'react';
import { type AccountRow, chain } from '../lib/client';
import { usdc } from '../lib/format';
import { useCouncil, useDenyList, useMe } from '../lib/queries';
import { PAYMENTS_OPEN, activatePayments, notePaymentsOpen, onChainAccount } from '../lib/wallet';
import { Dialog, ErrorNote, Icon, Spinner, useAction, useToast } from './kit';

const LATER = 'wd_activate_later';
const OPENED = 'wd_activate_open';
/** Long enough for the focus refetch after the passkey sheet closes to settle. */
const QUIET_MS = 2000;

const openedAccounts = new Set<string>();

function loadOpened() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(OPENED) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return;
    for (const address of raw) if (typeof address === 'string') openedAccounts.add(address);
  } catch {
    // Private mode: the in-memory set still covers this page.
  }
}

loadOpened();

function rememberOpen(address: string) {
  openedAccounts.add(address);
  try {
    sessionStorage.setItem(OPENED, JSON.stringify([...openedAccounts]));
  } catch {
    // The in-memory set still stops a second prompt on this page.
  }
}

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
  const [toast, say] = useToast();
  const [target, setTarget] = useState<AccountRow | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const [look, setLook] = useState(0);
  const knownOpen = useRef(new Set<string>());
  const showing = useRef(false);
  const busy = useRef(false);
  const quiet = useRef(false);
  const quietTimer = useRef<number | null>(null);

  const armQuiet = () => {
    quiet.current = true;
    if (quietTimer.current) window.clearTimeout(quietTimer.current);
    quietTimer.current = window.setTimeout(() => {
      quiet.current = false;
      quietTimer.current = null;
      setLook((n) => n + 1);
    }, QUIET_MS);
  };

  useEffect(() => () => {
    if (quietTimer.current) window.clearTimeout(quietTimer.current);
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const address = (event as CustomEvent<string>).detail;
      rememberOpen(address);
      knownOpen.current.add(address);
      if (busy.current) return;
      setSteps([]);
      setTarget((current) => {
        if (current?.address !== address) return current;
        showing.current = false;
        return null;
      });
      armQuiet();
    };
    window.addEventListener(PAYMENTS_OPEN, onOpen);
    return () => window.removeEventListener(PAYMENTS_OPEN, onOpen);
  }, []);

  useEffect(() => {
    if (!target) showing.current = false;
  }, [target]);

  useEffect(() => {
    if (!me || !council.data?.auditorKey || deny.isLoading || busy.current || showing.current || quiet.current || postponed()) return;
    const passkeys = me.passkeys.map((p) => p.credential_id);
    const denied = new Set((deny.data?.accounts ?? []).map((d) => d.account));
    const skip = new Set([...knownOpen.current, ...openedAccounts]);
    const candidates = accountsNeedingPayments(me.accounts, passkeys, skip, denied);
    let cancel = false;
    void (async () => {
      for (const account of candidates) {
        if (openedAccounts.has(account.address)) continue;
        const row = await onChainAccount(account.address);
        // Signing can finish while this read is in flight. A still-empty chain
        // read must not put the dialog back up for an account that just signed.
        if (cancel || busy.current || showing.current || quiet.current) return;
        if (openedAccounts.has(account.address)) continue;
        if (row) {
          rememberOpen(account.address);
          knownOpen.current.add(account.address);
          continue;
        }
        showing.current = true;
        setSteps([]);
        setTarget(account);
        return;
      }
      if (!cancel && !showing.current) setTarget(null);
    })();
    return () => { cancel = true; };
  }, [me, council.data?.auditorKey, deny.isLoading, deny.data, look]);

  const activate = useAction(async () => {
    if (!target || busy.current) return;
    const account = target;
    busy.current = true;
    setSteps([]);
    try {
      const result = await activatePayments(account, (s) => setSteps((p) => [...p, s]));
      rememberOpen(account.address);
      knownOpen.current.add(account.address);
      notePaymentsOpen(account.address);
      armQuiet();
      showing.current = false;
      setSteps([]);
      setTarget(null);
      say(result.funded > 0n
        ? `${usdc(result.funded)} is ready to send, and other people can pay this account.`
        : 'Private payments are on. Other people can pay this account.');
    } finally {
      busy.current = false;
      setSteps([]);
    }
  });

  const close = () => {
    if (activate.busy || busy.current) return;
    if (!target || !openedAccounts.has(target.address)) postpone();
    showing.current = false;
    setTarget(null);
    setSteps([]);
  };

  return (
    <>
      {toast}
      {target && (
        <Dialog
          title="Receive private payments"
          sub={`${target.label} cannot be paid privately yet.`}
          icon="lock"
          tone="brand"
          onClose={close}
          footer={(
            <>
              <button className="btn sec" type="button" onClick={close} disabled={activate.busy}>Not now</button>
              <button className="btn pri" type="button" onClick={() => activate.run()} disabled={activate.busy || busy.current} autoFocus>
                {activate.busy ? <Spinner /> : <Icon name="fingerprint" size={16} />}
                {activate.busy ? 'Turning on…' : 'Turn on private payments'}
              </button>
            </>
          )}
        >
          <p style={{ margin: 0 }}>
            {chain.network === 'testnet'
              ? 'Confirm your passkey a few times. The first publishes the key a payment is encrypted to, so this account can receive. Then 10 test USDC is added so you can send one too.'
              : 'Confirm your passkey once. That publishes the key a payment is encrypted to, so this account can receive before it holds any USDC.'}
          </p>
          <Steps steps={steps} done={!activate.busy && !activate.error} />
          <ErrorNote error={activate.error} />
        </Dialog>
      )}
    </>
  );
}
