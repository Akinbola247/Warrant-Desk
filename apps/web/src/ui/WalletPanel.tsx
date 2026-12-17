import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { read } from '@warrant-desk/chain';
import { type AccountRow, type Verification, cachedRoot, chain } from '../lib/client';
import { useCouncil, useDenyList } from '../lib/queries';
import { type Wallet, PAYMENTS_OPEN, activatePayments, deposit, isUnlocked, loadWallet, merge, notePaymentsOpen, onChainAccount, publicUsdc, register, send, walletKeys, withdraw } from '../lib/wallet';
import { ago, dateTime, parseUsdc, usdc } from '../lib/format';
import { AccountLink, Banner, Copy, Empty, ErrorNote, Field, Icon, Note, Spinner, Tabs, TxLink, useAction, useToast } from './kit';

const KIND: Record<string, [string, 'ok' | 'info' | 'mut' | 'warn', string]> = {
  registered: ['Opened', 'mut', 'unlock'],
  deposited: ['Added', 'ok', 'download'],
  made_spendable: ['Made spendable', 'mut', 'refresh'],
  received: ['Received', 'ok', 'receive'],
  sent: ['Sent', 'info', 'send'],
  withdrew: ['Withdrew', 'warn', 'upload'],
};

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

function amountProblem(input: string, spendable: bigint): string | undefined {
  if (!input.trim()) return undefined;
  try {
    const v = parseUsdc(input);
    if (v <= 0n) return 'Enter an amount greater than zero.';
    if (v > spendable) return 'More than the spendable balance.';
  } catch {
    return 'Enter an amount like 12.50.';
  }
  return undefined;
}

/** Whether the policy currently allows this account to move confidential USDC. null while unknown. */
function useAuthorized(address: string) {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    const id = address.trim();
    if (!StrKey.isValidContract(id) && !StrKey.isValidEd25519PublicKey(id)) {
      setOk(null);
      return;
    }
    let cancel = false;
    read<boolean>(chain, chain.contracts.policy, 'is_authorized', { account: id, token: chain.contracts.token })
      .then((v) => { if (!cancel) setOk(v); })
      .catch(() => { if (!cancel) setOk(null); });
    return () => { cancel = true; };
  }, [address]);
  return ok;
}

function useLimits(address: string) {
  const [limits, setLimits] = useState<{ limit: bigint | null; in: bigint; out: bigint } | null>(null);
  useEffect(() => {
    Promise.all([
      read<bigint | undefined>(chain, chain.contracts.policy, 'monthly_limit', { account: address }),
      read<bigint>(chain, chain.contracts.token, 'month_usage', { account: address, flow: 0 }),
      read<bigint>(chain, chain.contracts.token, 'month_usage', { account: address, flow: 1 }),
    ])
      .then(([limit, i, o]) => setLimits({ limit: limit === undefined ? null : BigInt(limit), in: BigInt(i), out: BigInt(o) }))
      .catch(() => setLimits(null));
  }, [address]);
  return limits;
}

/**
 * One account's confidential balance: open it, add funds, pay, withdraw,
 * and its full history, rebuilt from the chain with the viewing key.
 */
export function WalletPanel({ account, verification, canSign, verifyLink }: { account: AccountRow; verification: Verification; canSign: boolean; verifyLink: string }) {
  const council = useCouncil();
  const deny = useDenyList();
  const listed = (id: string) => deny.data?.accounts.find((d) => d.account === id);
  const [toast, say] = useToast();
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [pub, setPub] = useState<bigint | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawTo, setWithdrawTo] = useState(account.address);
  const [tab, setTab] = useState<'send' | 'add' | 'withdraw' | 'receive'>('send');
  const [wrapping, setWrapping] = useState(false);
  /** After a withdraw this session, do not pull public USDC back into confidential. */
  const skipAutoWrap = useRef(false);
  const autoWrapAttempted = useRef(false);
  const ownDenial = listed(account.address);
  const payeeDenial = listed(to.trim());
  const withdrawDenial = listed(withdrawTo.trim());
  const payeeAllowed = useAuthorized(to);
  const withdrawAllowed = useAuthorized(withdrawTo);
  const sendProblem = wallet ? amountProblem(amount, wallet.state.spend.v) : undefined;
  const withdrawProblem = wallet ? amountProblem(withdrawAmount, wallet.state.spend.v) : undefined;
  const limits = useLimits(account.address);
  const progress = (s: string) => setSteps((p) => [...p, s]);
  const groupKey = council.data?.auditorKey ?? null;
  const known = isUnlocked(account.address) || Boolean(cachedRoot());
  /** False until this account has published the key a sender encrypts to. */
  const [chainOpen, setChainOpen] = useState<boolean | null>(null);
  const forcedOpen = useRef(false);

  const refresh = useCallback(async (until?: (w: Wallet) => boolean) => {
    const k = await walletKeys(account);
    for (let i = 0; i < 10; i++) {
      const [w, p] = await Promise.all([loadWallet(account.address, k), publicUsdc(account.address)]);
      setWallet(w);
      setPub(p);
      if (w.inSync && (!until || until(w))) return w;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return undefined;
  }, [account]);

  useEffect(() => {
    autoWrapAttempted.current = false;
    skipAutoWrap.current = false;
    forcedOpen.current = false;
    setChainOpen(null);
  }, [account.address]);

  useEffect(() => {
    let cancel = false;
    onChainAccount(account.address)
      .then((row) => { if (!cancel) setChainOpen(forcedOpen.current || Boolean(row)); })
      .catch(() => { if (!cancel && !forcedOpen.current) setChainOpen(null); });
    const onOpen = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== account.address) return;
      forcedOpen.current = true;
      setChainOpen(true);
    };
    window.addEventListener(PAYMENTS_OPEN, onOpen);
    return () => {
      cancel = true;
      window.removeEventListener(PAYMENTS_OPEN, onOpen);
    };
  }, [account.address, wallet?.registered, Boolean(wallet?.onChain)]);

  useEffect(() => {
    if (!known) {
      publicUsdc(account.address).then(setPub).catch(() => undefined);
      return;
    }
    setLoadError(null);
    refresh().catch(setLoadError);
  }, [account.address, known, refresh]);

  const openWallet = useAction(async () => {
    setSteps(['Unlocking with your passkey']);
    await refresh();
    setSteps([]);
  });
  const readyWallet = async () => {
    if (wallet?.registered || wallet?.onChain) return wallet;
    setSteps([]);
    await register(account, progress);
    progress('Waiting for the archive');
    const w = await refresh((next) => next.registered);
    if (!w?.registered) throw new Error('The balance is not open yet.');
    return w;
  };

  const add = useAction(async () => {
    const v = parseUsdc(depositAmount);
    setSteps([]);
    await readyWallet();
    setSteps(['Moving public USDC']);
    await deposit(account, v);
    setDepositAmount('');
    setSteps(['Moving public USDC', 'Making it spendable']);
    await refresh();
    await merge(account);
    setSteps([]);
    await refresh();
    say(`${usdc(v)} added to your spendable balance`);
  });
  const fold = useAction(async () => {
    await merge(account);
    await refresh();
    say('Incoming funds are now spendable');
  });
  const pay = useAction(async () => {
    setSteps([]);
    const w = await readyWallet();
    const v = parseUsdc(amount);
    const r = await send(account, w.state, to.trim(), v, groupKey!, progress);
    progress('Waiting for the archive');
    setAmount('');
    setTo('');
    await refresh((w) => w.state.spend.v === r.next.spend.v);
    say(`${usdc(v)} sent`);
  });
  const activate = useAction(async () => {
    autoWrapAttempted.current = true;
    setSteps([]);
    try {
      const result = await activatePayments(account, progress);
      forcedOpen.current = true;
      setChainOpen(true);
      notePaymentsOpen(account.address);
      setSteps([]);
      await refresh();
      say(result.funded > 0n
        ? `${usdc(result.funded)} is ready to send privately`
        : 'Private payments are on. You can receive a private payment now.');
    } catch (err) {
      setSteps([]);
      const [open, pubNow] = await Promise.all([
        onChainAccount(account.address).catch(() => null),
        publicUsdc(account.address).catch(() => 0n),
      ]);
      if (open) {
        forcedOpen.current = true;
        setChainOpen(true);
        notePaymentsOpen(account.address);
      }
      if (pubNow > 0n) autoWrapAttempted.current = false;
      if (open) await refresh().catch(() => undefined);
      throw err;
    }
  });
  const out = useAction(async () => {
    setSteps([]);
    const w = await readyWallet();
    const v = parseUsdc(withdrawAmount);
    const r = await withdraw(account, w.state, withdrawTo.trim(), v, groupKey!, progress);
    progress('Waiting for the archive');
    setWithdrawAmount('');
    skipAutoWrap.current = true;
    await refresh((w) => w.state.spend.v === r.next.spend.v);
    say(`${usdc(v)} withdrawn to a public balance`);
  });

  const busy = openWallet.busy || add.busy || fold.busy || pay.busy || out.busy || wrapping || activate.busy;
  const blocked =
    account.status !== 'deployed'
      ? 'The account is still being created on Stellar.'
      : !canSign
        ? 'This account is controlled by another officer’s passkey.'
        : !groupKey
          ? 'council'
          : null;
  const showActivate = account.status === 'deployed' && canSign && blocked !== 'council' && !ownDenial && chainOpen === false && !wallet?.registered;

  // Public USDC (including intake forwards) → confidential when the session can sign.
  useEffect(() => {
    if (!known || !wallet || !canSign || Boolean(blocked) || Boolean(ownDenial)) return;
    if (skipAutoWrap.current || autoWrapAttempted.current || wrapping) return;
    if (openWallet.busy || add.busy || fold.busy || pay.busy || out.busy || activate.busy) return;
    if (!wallet.registered && !wallet.onChain) return;
    if (pub === null || pub <= 0n) return;

    autoWrapAttempted.current = true;
    const v = pub;
    setWrapping(true);
    setLoadError(null);
    void (async () => {
      try {
        setSteps(['Moving public USDC into confidential']);
        await deposit(account, v);
        setSteps(['Moving public USDC into confidential', 'Making it spendable']);
        await refresh();
        await merge(account);
        setSteps([]);
        await refresh();
        say(`${usdc(v)} moved into your confidential balance`);
      } catch (err) {
        setSteps([]);
        setLoadError(err);
        // Keep autoWrapAttempted so a cancelled passkey does not re-prompt in a loop.
      } finally {
        setWrapping(false);
      }
    })();
  }, [known, wallet, canSign, blocked, ownDenial, pub, wrapping, account, refresh, say, openWallet.busy, add.busy, fold.busy, pay.busy, out.busy, activate.busy]);
  const validTo = StrKey.isValidContract(to.trim()) || StrKey.isValidEd25519PublicKey(to.trim());
  const Locked = () => <span className="locked"><Icon name="lock" size={16} /><i /></span>;

  return (
    <div className="stack-l">
      {toast}
      {verification.status !== 'approved' ? (
        <Banner tone="info" icon="user" title="Open tier: 500 USDC a month" action={<Link className="btn sm pri" to={verifyLink}>Verify</Link>}>
          You can add and withdraw up to 500.00 USDC each way this month. Verify to raise the limit. A confidential payment is encrypted, so its amount is not counted.
        </Banner>
      ) : null}
      {blocked === 'council' ? (
        <Banner tone="info" icon="shield" title="Opens when the custodian council is active" action={<Link className="btn sm sec" to="/public/council">See the council</Link>}>
          Every payment is encrypted to the auditor key that the three custodians generate together. Until they have, no balance can be opened.
        </Banner>
      ) : blocked && account.status === 'pending' ? (
        <Banner tone="info" icon="clock" title="Creating your account">
          This takes a few seconds. Then you confirm your passkey once to turn on private payments.
        </Banner>
      ) : blocked ? (
        <Banner tone="warn" icon="alert" title="You cannot sign for this account">{blocked}</Banner>
      ) : null}
      {ownDenial && (
        <Banner tone="bad" icon="ban" title="This account is on the deny list" action={<Link className="btn sm sec" to="/public/deny-list">Public deny list</Link>}>
          {ownDenial.reason} Confidential transfers are refused until it is removed.
        </Banner>
      )}

      {showActivate && (
        <div className="stack-s">
          <Banner
            tone="brand"
            icon="fingerprint"
            title="Turn on private payments"
            action={(
              <button className="btn pri" type="button" onClick={() => activate.run()} disabled={busy}>
                {activate.busy ? <Spinner /> : <Icon name="fingerprint" size={16} />}
                {activate.busy ? 'Turning on…' : 'Turn on private payments'}
              </button>
            )}
          >
            {chain.network === 'testnet'
              ? 'You confirm your passkey a few times. The first publishes the key other people encrypt a payment to. Then 10 test USDC is added and moved into your spendable balance, so you can send and receive.'
              : 'Confirm your passkey once. This publishes the key other people encrypt a payment to, so this account can receive a private payment before it holds any USDC.'}
          </Banner>
          {(activate.busy || steps.length > 0) && <Steps steps={steps} done={!activate.busy && !activate.error} />}
          <ErrorNote error={activate.error} />
        </div>
      )}
      {activate.error != null && !showActivate ? <ErrorNote error={activate.error} /> : null}

      <section className="card">
        <div className="balance-card">
          <div className="stack-s" style={{ gap: 6 }}>
            <span className="small muted row-s"><Icon name="lock" size={14} />Spendable, confidential</span>
            <span className="big">{wallet ? usdc(wallet.state.spend.v) : <Locked />}</span>
            <span className="xs muted">Encrypted on-chain. Only you can read it, and an authority only with an approved warrant.</span>
          </div>
          <div className="stack-s" style={{ gap: 6 }}>
            <span className="small muted">Incoming, confidential</span>
            <span className="mid">{wallet ? usdc(wallet.state.receive.v) : <Locked />}</span>
            {wallet && wallet.state.receive.v > 0n ? (
              <button className="btn sm sec" style={{ alignSelf: 'flex-start' }} onClick={() => fold.run()} disabled={busy || Boolean(ownDenial)}>{fold.busy ? <Spinner /> : <Icon name="refresh" size={14} />}Make spendable</button>
            ) : <span className="xs muted">Payments you receive land here first</span>}
          </div>
          <div className="stack-s" style={{ gap: 6 }}>
            <span className="small muted">Public USDC</span>
            <span className="mid">{pub === null ? '—' : usdc(pub)}</span>
            <span className="xs muted">Visible on-chain. It moves into your confidential balance once private payments are on.</span>
          </div>
        </div>
        {(wrapping || (wallet && loadError != null)) && (
          <div className="card-b stack">
            {wrapping ? <Steps steps={steps} done={false} /> : null}
            <ErrorNote error={loadError} />
          </div>
        )}
        {known && !wallet && !loadError && !wrapping && (
          <div className="card-b"><span className="small muted row-s"><Spinner />Opening your balance</span></div>
        )}
        {(!known || loadError != null) && !wallet && !showActivate && (
          <div className="card-b stack">
            <div className="row" style={{ gap: 16, alignItems: 'center' }}>
              <p className="small muted grow" style={{ margin: 0 }}>This sign-in did not unlock the balance. Unlock it once with your passkey. The next sign-in does it on its own, and the passkey is only asked for again when you move money.</p>
              <button className="btn pri" onClick={() => openWallet.run()} disabled={busy || !canSign || Boolean(blocked) || Boolean(ownDenial)}>{openWallet.busy ? <Spinner /> : <Icon name="fingerprint" size={16} />}{openWallet.busy ? 'Unlocking…' : 'Unlock balance'}</button>
            </div>
            <Steps steps={steps} done={!openWallet.busy && !openWallet.error} />
            <ErrorNote error={openWallet.error ?? loadError} />
          </div>
        )}
        <div className="card-f row-s"><span>Account</span><AccountLink id={account.address} /></div>
      </section>
      <ErrorNote error={fold.error} />

      {wallet && (chainOpen || wallet.registered) && (
        <section className="card">
          <div style={{ padding: '0 20px' }}>
            <Tabs tabs={[['send', 'Send'], ['add', 'Add funds'], ['withdraw', 'Withdraw'], ['receive', 'Receive']]} value={tab} onChange={setTab} />
          </div>
          {!wallet.inSync && <div className="card-b" style={{ paddingBottom: 0 }}><Note tone="info" icon="clock">Catching up with the latest transactions…</Note></div>}
          <div className="card-b">
            {tab === 'send' && (
              <form className="stack" style={{ maxWidth: 560 }} onSubmit={(e) => { e.preventDefault(); pay.run(); }}>
                <Field label="To" htmlFor="pay-to" help="A Warrant Desk account that has turned on private payments." error={to.trim() && !validTo ? 'Not a Stellar account or contract address.' : undefined}>
                  <input id="pay-to" className="in mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="C… or G…" spellCheck={false} />
                </Field>
                <Field label="Amount" htmlFor="pay-amt" help={`Spendable: ${usdc(wallet.state.spend.v)}`} error={sendProblem}>
                  <div className="in-affix"><input id="pay-amt" className="in" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /><span>USDC</span></div>
                </Field>
                <div className="row-s">
                  <button className="btn pri" disabled={busy || Boolean(blocked) || Boolean(ownDenial) || Boolean(payeeDenial) || payeeAllowed === false || Boolean(sendProblem) || !validTo || !amount}>{pay.busy ? <Spinner /> : <Icon name="send" size={15} />}{pay.busy ? 'Sending…' : 'Send confidentially'}</button>
                  <span className="xs muted">The amount is encrypted; the network sees only that a transfer happened.</span>
                </div>
                {pay.busy || pay.error ? <Steps steps={steps} done={false} /> : null}
                {payeeDenial && !ownDenial && <Note tone="bad" title="That account is on the deny list">{payeeDenial.reason} A payment to it will be refused. <Link to="/public/deny-list">Public deny list</Link></Note>}
                {payeeAllowed === false && !payeeDenial && <Note tone="bad" title="That account cannot receive">It is on the deny list, or its verification was removed. The payment was not started.</Note>}
                <ErrorNote error={pay.error} />
              </form>
            )}
            {tab === 'add' && (
              <form className="stack" style={{ maxWidth: 560 }} onSubmit={(e) => { e.preventDefault(); add.run(); }}>
                <p className="small muted">Moves public USDC into the spendable confidential balance. Usually happens automatically when you open the wallet; use this if you skipped that or need a partial amount.</p>
                <Field label="Amount" htmlFor="dep-amt" help={pub !== null ? `Public USDC available: ${usdc(pub)}` : undefined}>
                  <div className="in-affix"><input id="dep-amt" className="in" inputMode="decimal" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="0.00" /><span>USDC</span></div>
                </Field>
                <div><button className="btn pri" disabled={busy || Boolean(blocked) || Boolean(ownDenial) || !depositAmount || !pub}>{add.busy ? <Spinner /> : <Icon name="download" size={15} />}{add.busy ? 'Adding…' : 'Add to confidential balance'}</button></div>
                {add.busy || add.error ? <Steps steps={steps} done={!add.busy} /> : null}
                <ErrorNote error={add.error} />
              </form>
            )}
            {tab === 'withdraw' && (
              <form className="stack" style={{ maxWidth: 560 }} onSubmit={(e) => { e.preventDefault(); out.run(); }}>
                <p className="small muted">Turns confidential USDC back into public USDC, visible on-chain.</p>
                <Field label="Amount" htmlFor="wd-amt" help={`Spendable: ${usdc(wallet.state.spend.v)}`} error={withdrawProblem}>
                  <div className="in-affix"><input id="wd-amt" className="in" inputMode="decimal" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="0.00" /><span>USDC</span></div>
                </Field>
                <Field label="To" htmlFor="wd-to" help="Must be a verified account. Defaults to this account."><input id="wd-to" className="in mono" value={withdrawTo} onChange={(e) => setWithdrawTo(e.target.value)} spellCheck={false} /></Field>
                <div><button className="btn sec" disabled={busy || Boolean(blocked) || Boolean(ownDenial) || Boolean(withdrawDenial) || withdrawAllowed === false || Boolean(withdrawProblem) || !withdrawAmount}>{out.busy ? <Spinner /> : <Icon name="upload" size={15} />}{out.busy ? 'Withdrawing…' : 'Withdraw'}</button></div>
                {withdrawDenial && !ownDenial && <Note tone="bad" title="That account is on the deny list">{withdrawDenial.reason} A withdrawal to it will be refused.</Note>}
                {withdrawAllowed === false && !withdrawDenial && <Note tone="bad" title="That account cannot receive">It is on the deny list, or its verification was removed. The withdrawal was not started.</Note>}
                {out.busy || out.error ? <Steps steps={steps} done={false} /> : null}
                <ErrorNote error={out.error} />
              </form>
            )}
            {tab === 'receive' && (
              <div className="stack" style={{ maxWidth: 640 }}>
                <div className="stack-s">
                  <p className="small" style={{ margin: 0, fontWeight: 600 }}>Deposit address</p>
                  <p className="small muted" style={{ margin: 0 }}>
                    Share this to get paid in USDC — employers, wallets, and exchanges.
                    {chain.network === 'testnet' && <> To try a payment, <Link to={account.org_id ? `/org/${account.org_id}/faucet` : '/faucet'}>get 10 test USDC</Link>.</>}
                    {' '}A later payment lands here and moves into confidential when you open the wallet.
                  </p>
                  {account.deposit_g ? (
                    <div className="hash row-s" style={{ justifyContent: 'space-between' }}>
                      <span className="mono break">{account.deposit_g}</span>
                      <Copy value={account.deposit_g} label="Copy deposit address" />
                    </div>
                  ) : (
                    <Note tone="info" icon="clock">Your deposit address is being prepared…</Note>
                  )}
                </div>
                <div className="stack-s" style={{ paddingTop: 8, borderTop: '1px solid var(--line, #e8e4df)' }}>
                  <p className="small" style={{ margin: 0, fontWeight: 600 }}>Confidential address</p>
                  <p className="small muted" style={{ margin: 0 }}>
                    For a private payment from another Warrant Desk account. It can be paid as soon as private payments are on.
                  </p>
                  <div className="hash row-s" style={{ justifyContent: 'space-between' }}>
                    <span className="mono break">{account.address}</span>
                    <Copy value={account.address} label="Copy confidential address" />
                  </div>
                </div>
              </div>
            )}
          </div>
          {limits && (
            <div className="card-f">
              This month: {usdc(limits.in)} added and {usdc(limits.out)} withdrawn{limits.limit !== null ? `, of ${usdc(limits.limit)} allowed each way${verification.status === 'approved' ? ' at your verification tier' : ' until you verify'}` : '; no monthly limit at your tier'}.
            </div>
          )}
        </section>
      )}

      {wallet && (
        <section className="card">
          <div className="card-h"><div className="grow"><h3>History</h3><p>Amounts opened on this device with your viewing key</p></div></div>
          {!wallet.history.length ? <Empty icon="list" title="No transactions yet" /> : (
            <div className="scroll-x">
              <table className="t">
                <thead><tr><th>Activity</th><th>Counterparty</th><th className="right">Amount</th><th>Transaction</th><th className="right">When</th></tr></thead>
                <tbody>
                  {wallet.history.map((h) => {
                    const [label, tone, icon] = KIND[h.kind];
                    const neg = h.kind === 'sent' || h.kind === 'withdrew';
                    return (
                      <tr key={h.id}>
                        <th><span className="row-s"><span className={`ic-tile sm ${tone === 'mut' ? '' : tone}`}><Icon name={icon} size={14} /></span>{label}</span></th>
                        <td className="mono small">{h.counterparty ? `${h.counterparty.slice(0, 4)}…${h.counterparty.slice(-4)}` : '—'}</td>
                        <td className={`right num ${neg ? '' : 'ok-text'}`}>{h.amount === undefined ? '—' : `${neg ? '−' : '+'}${usdc(h.amount)}`}</td>
                        <td><TxLink tx={h.tx} /></td>
                        <td className="right small muted nowrap" title={dateTime(h.at)}>{ago(h.at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
