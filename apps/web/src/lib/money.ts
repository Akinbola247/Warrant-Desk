/** One account's money: its private balance, what is still public, and every way to move it. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type AccountRow, SentForApproval, cachedRoot } from './client';
import { usdc } from './format';
import { useCouncil, useDenyList } from './queries';
import {
  PAYMENTS_OPEN, STEP, type Wallet, activatePayments, deposit, isUnlocked, loadWallet, merge, movableIn, notePaymentsOpen, onChainAccount, payToAnchor, publicUsdc, send, settledAs,
  walletKeys, withdraw,
} from './wallet';
import { toast } from '../ui/kit';

export type FlowKey = 'unlock' | 'turnon' | 'merge' | 'movein' | 'pay' | 'bank';
export interface FlowState { key: FlowKey; steps: string[]; busy: boolean; error?: unknown }
/** Why this account cannot move money from here, if it cannot. */
export type Hold = 'creating' | 'failed' | 'other' | 'council' | 'blocked' | null;
/** A payment's outcome: sent, or waiting for other officers to approve it. */
export interface Paid { tx?: string; balance: bigint; waiting?: SentForApproval }

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `paused`: something waits for approval that the balance must not change
 * under, so nothing is moved in on its own meanwhile.
 */
export function useMoney(account: AccountRow, canSign: boolean, opts: { autoMove?: boolean; paused?: boolean } = {}) {
  const qc = useQueryClient();
  const council = useCouncil();
  const deny = useDenyList();
  const { address } = account;
  const acct = useRef(account);
  acct.current = account;

  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [pub, setPub] = useState<bigint | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [flow, setFlow] = useState<FlowState | null>(null);
  const running = useRef(false);
  const forcedOpen = useRef(false);
  // A payment whose outcome is not known yet, until it is settled or its dialog is closed.
  const unsure = useRef<{ to: string; amount: bigint; out: boolean; before: ReadonlySet<string> } | null>(null);
  // Public USDC is moved in on its own once, when the balance is first shown.
  const autoMove = useRef(opts.autoMove !== false);

  const ready = account.status === 'deployed';
  const groupKey = council.data?.auditorKey ?? null;
  const denial = deny.data?.accounts.find((d) => d.account === address);
  const hold: Hold = account.status === 'pending' ? 'creating' : account.status === 'failed' ? 'failed' : denial ? 'blocked' : !canSign ? 'other' : council.data && !groupKey ? 'council' : null;
  const known = canSign && ready && (isUnlocked(address) || Boolean(cachedRoot()));

  /** Reads the balance again, waiting until it agrees with the chain. */
  const refresh = useCallback(async (until?: (w: Wallet) => boolean): Promise<Wallet | undefined> => {
    const k = await walletKeys(acct.current);
    for (let i = 0; i < 10; i++) {
      const [w, p] = await Promise.all([loadWallet(acct.current.address, k), publicUsdc(acct.current.address)]);
      setWallet(w);
      setPub(p);
      if (w.inSync && (!until || until(w))) return w;
      await pause(3000);
    }
    return undefined;
  }, []);

  const run = useCallback(async <T,>(key: FlowKey, fn: (progress: (s: string) => void) => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setFlow({ key, steps: [], busy: true });
    try {
      const r = await fn((s) => setFlow((f) => f && { ...f, steps: [...f.steps, s] }));
      setFlow(null);
      return r;
    } catch (error) {
      setFlow((f) => ({ key, steps: f?.steps ?? [], busy: false, error }));
      return undefined;
    } finally {
      running.current = false;
      void qc.invalidateQueries({ queryKey: ['month', address] });
      void qc.invalidateQueries({ queryKey: ['approvals'] });
    }
  }, [qc, address]);

  // Whether other people can already pay this account privately.
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    onChainAccount(address)
      .then((row) => !gone && setOpen(forcedOpen.current || Boolean(row)))
      // Unknown after an error: offer turning on, which checks again.
      .catch(() => !gone && setOpen((o) => o ?? false));
    const onOpen = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== address) return;
      forcedOpen.current = true;
      setOpen(true);
    };
    window.addEventListener(PAYMENTS_OPEN, onOpen);
    return () => {
      gone = true;
      window.removeEventListener(PAYMENTS_OPEN, onOpen);
    };
  }, [address, ready]);

  useEffect(() => {
    if (!ready) return;
    if (known) refresh().catch(setLoadError);
    else publicUsdc(address).then(setPub).catch(() => undefined);
  }, [address, ready, known, refresh]);

  // Payments that arrive while the page is open.
  useEffect(() => {
    if (!ready) return;
    const t = setInterval(() => {
      if (document.hidden || running.current) return;
      if (!isUnlocked(address)) {
        publicUsdc(address).then(setPub).catch(() => undefined);
        return;
      }
      void (async () => {
        const k = await walletKeys(acct.current);
        const [w, p] = await Promise.all([loadWallet(address, k), publicUsdc(address)]);
        if (running.current) return;
        setWallet(w);
        setPub(p);
      })().catch(() => undefined);
    }, 30_000);
    return () => clearInterval(t);
  }, [address, ready]);

  const unlock = () => run('unlock', async (p) => {
    setLoadError(null);
    p('Confirm with your passkey: show your balance');
    await refresh();
  });

  const moveIn = (amount?: bigint) => run('movein', async (p) => {
    autoMove.current = false;
    const want = amount ?? (await publicUsdc(address));
    const v = await movableIn(address, want);
    if (v <= 0n) throw new Error('You have reached this month’s limit for moving money in. The rest can be moved next month, or once you are verified.');
    if (amount !== undefined && v < amount) throw new Error(`This month’s limit lets you move ${usdc(v)} more. Enter that amount or less.`);
    p(STEP.moveIn);
    await deposit(acct.current, v);
    p(STEP.wait);
    await refresh((w) => w.state.receive.v >= v);
    p(STEP.add);
    await merge(acct.current);
    p(STEP.wait);
    await refresh((w) => w.state.receive.v === 0n);
    toast(`${usdc(v)} is now in your private balance`);
    return true;
  });

  const add = () => run('merge', async (p) => {
    p(STEP.add);
    await merge(acct.current);
    p(STEP.wait);
    await refresh((w) => w.state.receive.v === 0n);
    toast('Added. You can spend it now.');
    return true;
  });

  const turnOn = () => run('turnon', async (p) => {
    autoMove.current = false;
    try {
      const { funded } = await activatePayments(acct.current, p);
      forcedOpen.current = true;
      setOpen(true);
      notePaymentsOpen(address);
      p(STEP.wait);
      await refresh((w) => w.registered && w.state.receive.v === 0n);
      toast(funded > 0n ? `Private payments are on. ${usdc(funded)} is ready to send.` : 'Private payments are on. People can pay you now.');
      return true;
    } catch (e) {
      // It may have stopped halfway: show what did happen before saying what did not.
      if (await onChainAccount(address).catch(() => null)) {
        forcedOpen.current = true;
        setOpen(true);
        notePaymentsOpen(address);
        await refresh().catch(() => undefined);
      }
      throw e;
    }
  });

  /** Sends privately, or with `out` withdraws to an ordinary address. */
  const pay = (to: string, amount: bigint, out: boolean) => run('pay', async (p): Promise<Paid> => {
    const last = unsure.current;
    const again = last && last.to === to && last.amount === amount && last.out === out ? last : null;
    // The balance must agree with the chain before a payment can be built from it.
    const w = wallet?.inSync && !again ? wallet : await refresh();
    if (!w) throw new Error('Your latest transactions are still settling. Try again in a minute.');
    // Trying again: the first attempt may have gone through since.
    const landed = again && settledAs(w, again.before, to, amount);
    if (landed) {
      unsure.current = null;
      return { tx: landed.tx, balance: w.state.spend.v };
    }
    const before = again?.before ?? new Set(w.history.map((h) => h.id));
    try {
      const r = await (out ? withdraw : send)(acct.current, w.state, to, amount, groupKey!, p);
      unsure.current = null;
      if (out) autoMove.current = false;
      p(STEP.wait);
      const after = await refresh((x) => x.state.spend.v === r.next.spend.v);
      return { tx: r.hash, balance: (after?.state ?? r.next).spend.v };
    } catch (e) {
      // Nothing was sent: it waits for the other officers.
      if (e instanceof SentForApproval) {
        unsure.current = null;
        return { balance: w.state.spend.v, waiting: e };
      }
      // The answer can get lost on the way back. Look before offering to try again.
      const now = await refresh().catch(() => undefined);
      const done = now && settledAs(now, before, to, amount);
      if (now && done) {
        unsure.current = null;
        return { tx: done.tx, balance: now.state.spend.v };
      }
      unsure.current = { to, amount, out, before };
      throw e;
    }
  });

  /**
   * Pays a bank anchor that is waiting for a withdrawal: public USDC already
   * in the account first, the rest out of the private balance, then one
   * transfer to the anchor's address. Safe to run again after a failure: what
   * was already taken out is public money in the account and is used first.
   */
  const payAnchor = (to: string, amount: bigint, anchor: { id: string; token: string }) => run('bank', async (p): Promise<Paid> => {
    autoMove.current = false;
    const w = wallet?.inSync ? wallet : await refresh();
    if (!w) throw new Error('Your latest transactions are still settling. Try again in a minute.');
    const pubNow = await publicUsdc(address);
    const fromPrivate = amount > pubNow ? amount - pubNow : 0n;
    if (fromPrivate > w.state.spend.v) throw new Error(`That is more than you have available (${usdc(w.state.spend.v + pubNow)}).`);
    if (fromPrivate > 0n) {
      const r = await withdraw(acct.current, w.state, address, fromPrivate, groupKey!, p);
      p(STEP.wait);
      await refresh((x) => x.state.spend.v === r.next.spend.v);
    }
    p(STEP.toBank);
    let sent;
    try {
      sent = await payToAnchor(acct.current, to, amount, anchor);
    } catch (e) {
      if (!(e instanceof SentForApproval)) throw e;
      const after = await refresh();
      return { balance: after?.state.spend.v ?? w.state.spend.v - fromPrivate, waiting: e };
    }
    p(STEP.wait);
    const after = await refresh();
    return { tx: sent.hash, balance: after?.state.spend.v ?? w.state.spend.v - fromPrivate };
  });

  const isOpen = open === true || Boolean(wallet?.registered);
  useEffect(() => {
    if (!autoMove.current || opts.paused || !wallet || hold || !groupKey || !isOpen || pub === null || running.current) return;
    autoMove.current = false;
    if (pub > 0n) void moveIn();
  });

  return {
    account, wallet, pub, hold, denial, flow, loadError, canSign,
    /** Private payments are on. Null until that is known. */
    on: isOpen ? true : open,
    /** The balance is being read without asking for anything. */
    opening: known && !wallet && !loadError,
    busy: Boolean(flow?.busy),
    unlock, moveIn, add, turnOn, pay, payAnchor, refresh, groupKey,
    reload: () => { setLoadError(null); refresh().catch(setLoadError); },
    clear: () => {
      if (!running.current) unsure.current = null;
      setFlow((f) => (f?.busy ? f : null));
    },
  };
}

export type Money = ReturnType<typeof useMoney>;
