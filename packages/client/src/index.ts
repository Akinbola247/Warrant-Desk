/**
 * Warrant Desk client SDK: private USDC payments with lawful access, in your
 * own web app.
 *
 *   const wd = await WarrantDesk.connect({ publishableKey: 'pk_test_…' });
 *   const account = await wd.createAccount({ name: 'ada@example.com' });
 *   await account.ready();
 *   await account.enablePayments();
 *   await account.pay('C…', '12.50');
 *
 * Each person's passkey is made on your site and controls their own account
 * on Stellar. Their private keys come from the passkey (its PRF extension) and
 * stay in the page; proofs are made in the browser. Warrant Desk pays the
 * network fees, keeps the account under its policy (limits, the public deny
 * list) and opens an account's records only under a warrant two of three
 * independent custodians approve, telling the holder through `notices()`.
 * Neither your servers nor Warrant Desk's can move anyone's money.
 */
import './polyfill.js';
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  type ArchiveRow,
  type Call,
  ChainError,
  type HistoryLine,
  type Network,
  read,
  signWithPasskey,
  signerVerifier,
  simulate,
  tokenCalls,
  walletFromEvents,
} from '@warrant-desk/chain';
import {
  type AccountKeys,
  type Prover,
  type WalletState,
  buildTransfer,
  buildWithdraw,
  consistent,
  initCrypto,
  keysFromPasskey,
  pointFromBytes,
  registerInputs,
  registerPayload,
} from '@warrant-desk/sdk';
import { type Amount, formatUsdc, toUnits } from './amount.js';
import { WarrantDeskError, fromStatus } from './errors.js';
import { b64url, capabilities, createPasskey, fromB64url, randomChallenge, usePasskey } from './passkey.js';

export { formatUsdc, toUnits, type Amount } from './amount.js';
export { WarrantDeskError, type ErrorCode } from './errors.js';

export const DEFAULT_API_URL = 'https://warrant-desk.fly.dev/api';

export interface ConnectOptions {
  /** The app's publishable key (pk_test_… or pk_live_…), from the developer console. */
  publishableKey: string;
  /** Where the Warrant Desk API is. Defaults to the hosted service. */
  apiUrl?: string;
  /** Where to remember which account this browser uses. `null` remembers nothing. Defaults to localStorage. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

export interface ClientConfig {
  app: { id: string; name: string };
  mode: 'test' | 'live';
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  auditorId: number;
  /** The council's key, hex. Null until the custodians have made it. */
  auditorKey: string | null;
  contracts: { token: string; usdc: string; policy: string; registry: string; accountFactory: string; webauthnVerifier: string };
  /** Whether test USDC can be had (test mode only). */
  faucet: boolean;
}

/** Where a slow operation is, for a progress line. */
export type Step = 'checking' | 'accepting' | 'proving' | 'signing' | 'sending' | 'done';
export type OnStep = (step: Step) => void;

export interface Transaction {
  hash: string;
  ledger: number;
  /** Network fee Warrant Desk paid, in stroops of XLM. */
  feeCharged: number;
}

export interface Balance {
  /** Spendable now, in 7-decimal units. */
  available: bigint;
  /** Received privately, waiting to be accepted into `available`. */
  incoming: bigint;
  /** Ordinary (public) USDC on the account, which `moveIn` makes private. */
  public: bigint;
  paymentsEnabled: boolean;
  /** False for a few seconds after a transaction, until Warrant Desk's archive has it. */
  inSync: boolean;
}

export interface Activity {
  id: string;
  at: string;
  /** Stellar transaction hash. */
  tx: string;
  kind: 'enabled' | 'moved_in' | 'accepted' | 'received' | 'sent' | 'withdrew';
  /** Read with this person's keys; never public for `sent` and `received`. */
  amount?: bigint;
  counterparty?: string;
}

export interface Notice {
  id: string;
  type: string;
  created: string;
  data: Record<string, unknown>;
}

export interface AccountStatus {
  address: string;
  /** The account exists on Stellar. */
  ready: boolean;
  paymentsEnabled: boolean;
  /** On Warrant Desk's public deny list: it can neither send nor receive. */
  blocked: boolean;
  /** Most that may move in, and out, each calendar month; null when there is no limit. */
  monthlyLimit: bigint | null;
  movedInThisMonth: bigint;
  movedOutThisMonth: bigint;
}

interface Remembered {
  address: string;
  credentialId: string;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const KIND: Record<HistoryLine['kind'], Activity['kind']> = {
  registered: 'enabled', deposited: 'moved_in', made_spendable: 'accepted', received: 'received', sent: 'sent', withdrew: 'withdrew',
};

const browserStorage = () => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export class WarrantDesk {
  private prover?: Promise<Prover>;

  private constructor(
    private readonly key: string,
    private readonly apiUrl: string,
    private readonly storage: ConnectOptions['storage'],
    public config: ClientConfig,
  ) {}

  /** Checks the key and loads what the SDK needs about the deployment. */
  static async connect(opts: ConnectOptions): Promise<WarrantDesk> {
    if (!/^pk_(test|live)_/.test(opts.publishableKey ?? '')) {
      throw new WarrantDeskError('unauthorized', 'Pass your app’s publishable key (pk_test_… or pk_live_…). Never put a secret key in a web page.');
    }
    const apiUrl = (opts.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    const wd = new WarrantDesk(opts.publishableKey, apiUrl, opts.storage === undefined ? browserStorage() : opts.storage, undefined as never);
    wd.config = await wd.api<ClientConfig>('/v1/client/config');
    return wd;
  }

  get app() {
    return this.config.app;
  }

  /** @internal */
  get network(): Network {
    return { rpcUrl: this.config.rpcUrl, networkPassphrase: this.config.networkPassphrase };
  }

  /** @internal Calls the Warrant Desk API with the publishable key. */
  async api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.apiUrl + path, {
        method,
        headers: { 'x-wd-key': this.key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new WarrantDeskError('network', 'Warrant Desk could not be reached. Check the connection and try again.');
    }
    const out = (await res.json().catch(() => ({}))) as { error?: string; code?: number };
    if (!res.ok) throw fromStatus(res.status, out.error ?? `Warrant Desk answered ${res.status}`, out.code);
    return out as T;
  }

  /** Whether this browser can hold a private balance: passkeys, with the PRF extension. `prf` is null when the browser does not say. */
  supports(): Promise<{ passkeys: boolean; prf: boolean | null }> {
    return capabilities();
  }

  private slot() {
    return `warrant-desk:${this.config.app.id}:account`;
  }

  /** The account this browser used last, if any. Not a secret: an address and a passkey id. */
  remembered(): Remembered | null {
    try {
      const v = JSON.parse(this.storage?.getItem(this.slot()) ?? 'null');
      return v && typeof v.address === 'string' && typeof v.credentialId === 'string' ? v : null;
    } catch {
      return null;
    }
  }

  private remember(r: Remembered) {
    try {
      this.storage?.setItem(this.slot(), JSON.stringify(r));
    } catch {
      // Storage may be off; the person picks their passkey next time.
    }
  }

  /** Forgets which account this browser used. The account itself is untouched. */
  forget() {
    try {
      this.storage?.removeItem(this.slot());
    } catch {
      // nothing stored
    }
  }

  /**
   * Makes a passkey on this site and the account it controls. `name` is how
   * the person's device lists the passkey (an email or user name).
   */
  async createAccount(opts: { name?: string; displayName?: string } = {}): Promise<Account> {
    const name = opts.name?.trim() || 'Private payments';
    const pk = await createPasskey(this.config.app.name, name, opts.displayName?.trim() || name);
    const made = await this.api<{ address: string; status: string }>('/v1/client/accounts', {
      publicKey: b64url(pk.publicKey),
      credentialId: b64url(pk.credentialId),
    });
    const keyData = new Uint8Array([...pk.publicKey, ...pk.credentialId]);
    this.remember({ address: made.address, credentialId: b64url(pk.credentialId) });
    return new Account(this, made.address, pk.credentialId, keyData, pk.root);
  }

  /**
   * Signs in with a passkey made on this site, and unlocks the account's keys
   * in the same prompt. Asks for the remembered passkey when there is one,
   * else lets the person pick from their device's passkeys for this site.
   */
  async signIn(opts: { anyPasskey?: boolean } = {}): Promise<Account> {
    const hint = opts.anyPasskey ? null : this.remembered();
    const got = await usePasskey(randomChallenge(), hint ? [fromB64url(hint.credentialId)] : []);
    const credentialId = b64url(got.credentialId);
    let found: { address: string; keyData: string };
    try {
      found = await this.api(`/v1/client/accounts/by-credential/${credentialId}`);
    } catch (err) {
      if (err instanceof WarrantDeskError && err.code === 'not_found') {
        if (hint?.credentialId === credentialId) this.forget();
        throw new WarrantDeskError('no_account', 'That passkey has no account in this app. Create one first.');
      }
      throw err;
    }
    if (!got.root) throw new WarrantDeskError('prf_unsupported', 'This passkey cannot open a private balance. Use a passkey from a recent phone, laptop or security key.');
    this.remember({ address: found.address, credentialId });
    return new Account(this, found.address, got.credentialId, fromB64url(found.keyData), got.root);
  }

  /** @internal Loads the circuits and the proving backend once. */
  getProver(): Promise<Prover> {
    this.prover ??= (async () => {
      const [{ Prover: P }, r, w, t] = await Promise.all([
        import('@warrant-desk/sdk'),
        import('@warrant-desk/sdk/circuits/register.json'),
        import('@warrant-desk/sdk/circuits/withdraw.json'),
        import('@warrant-desk/sdk/circuits/transfer.json'),
      ]);
      const threads = globalThis.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1;
      return new P({ register: r.default as never, withdraw: w.default as never, transfer: t.default as never }, threads);
    })();
    this.prover.catch(() => (this.prover = undefined));
    return this.prover;
  }

  /** @internal The council's key: payments are encrypted to it as well. */
  async auditorKey() {
    if (!this.config.auditorKey) this.config = await this.api<ClientConfig>('/v1/client/config');
    if (!this.config.auditorKey) throw new WarrantDeskError('council_not_ready', 'Payments are paused until the custodian council has made its key.');
    return pointFromBytes(Uint8Array.from(this.config.auditorKey.match(/../g)!.map((h) => parseInt(h, 16))));
  }
}

export class Account {
  private keys?: AccountKeys;
  private verifier?: Promise<string>;

  /** @internal Use `WarrantDesk.createAccount` or `signIn`. */
  constructor(
    private readonly wd: WarrantDesk,
    /** The account's Stellar address (C…). Share it to be paid. */
    readonly address: string,
    private readonly credentialId: Uint8Array,
    private readonly keyData: Uint8Array,
    private root: Uint8Array | null,
  ) {}

  private get token() {
    return this.wd.config.contracts.token;
  }

  private get calls() {
    return tokenCalls(this.token);
  }

  /** Waits until the account exists on Stellar: a few seconds after it was made. */
  async ready(timeoutMs = 120_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.wd.api<{ status: string; error: string | null }>(`/v1/client/accounts/${this.address}`);
      if (s.status === 'deployed') return;
      if (Date.now() > end) throw new WarrantDeskError('not_ready', `The account is not on Stellar yet${s.error ? ` (${s.error})` : ''}. Try again in a minute.`);
      await pause(2000);
    }
  }

  /** Asks for the passkey once, to open the account's private keys for this page. */
  async unlock(): Promise<void> {
    if (this.keys) return;
    if (!this.root) {
      const got = await usePasskey(randomChallenge(), [this.credentialId]);
      if (!got.root) throw new WarrantDeskError('prf_unsupported', 'This passkey cannot open a private balance. Use a passkey from a recent phone, laptop or security key.');
      this.root = got.root;
    }
    await initCrypto();
    this.keys = keysFromPasskey(this.root, this.token, this.address);
  }

  get unlocked() {
    return Boolean(this.keys);
  }

  /** Forgets the private keys in this page. The next private action asks for the passkey again. */
  lock() {
    this.keys = undefined;
    this.root = null;
  }

  private async privateKeys(): Promise<AccountKeys> {
    await this.unlock();
    return this.keys!;
  }

  // ------------------------------------------------------------ reading

  private async onChain(address = this.address): Promise<{ spendable: Uint8Array; receiving: Uint8Array; pvk: Uint8Array } | null> {
    try {
      const a = await read<{ spendable_commitment: Uint8Array; receiving_commitment: Uint8Array; viewing_public_key: Uint8Array }>(
        this.wd.network, this.token, 'confidential_balance', { account: address },
      );
      return { spendable: new Uint8Array(a.spendable_commitment), receiving: new Uint8Array(a.receiving_commitment), pvk: new Uint8Array(a.viewing_public_key) };
    } catch (e) {
      if (e instanceof ChainError) return null;
      throw e;
    }
  }

  private async authorized(address: string): Promise<boolean | null> {
    try {
      return Boolean(await read<boolean>(this.wd.network, this.wd.config.contracts.policy, 'is_authorized', { account: address, token: this.token }));
    } catch {
      return null;
    }
  }

  /** Ordinary (public) USDC held by the account. */
  async publicBalance(): Promise<bigint> {
    try {
      const v = await simulate(this.wd.network, this.wd.config.contracts.usdc, 'balance', [new Address(this.address).toScVal()]);
      return v ? BigInt(scValToNative(v) as bigint) : 0n;
    } catch (e) {
      if (e instanceof ChainError) return 0n;
      throw e;
    }
  }

  private async archive(): Promise<ArchiveRow[]> {
    const out: ArchiveRow[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await this.wd.api<{ events: ArchiveRow[] }>(`/v1/client/accounts/${this.address}/events?limit=500${after ? `&after=${after}` : ''}`);
      out.push(...page.events);
      if (page.events.length < 500) return out;
      after = page.events[page.events.length - 1].id;
    }
  }

  private async view() {
    const k = await this.privateKeys();
    const [rows, onChain] = await Promise.all([this.archive(), this.onChain()]);
    const view = walletFromEvents(rows, this.token, this.address, k.vk);
    const inSync = onChain
      ? consistent(view.state, { spendable: pointFromBytes(onChain.spendable), receiving: pointFromBytes(onChain.receiving) })
      : !view.registered;
    return { ...view, inSync, onChain };
  }

  /** The state once Warrant Desk's archive has caught up with the chain: needed to prove a payment. */
  private async freshView(timeoutMs = 45_000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await this.view();
      if (v.inSync) return v;
      if (Date.now() > end) throw new WarrantDeskError('out_of_sync', 'The latest transaction is not in Warrant Desk’s archive yet. Try again in a minute.');
      await pause(1500);
    }
  }

  /** Where the account stands: on Stellar, private payments on, blocked, and this month's limit. */
  async status(): Promise<AccountStatus> {
    const s = await this.wd.api<{ status: string }>(`/v1/client/accounts/${this.address}`);
    const ready = s.status === 'deployed';
    const [onChain, auth, limit, usedIn, usedOut] = await Promise.all([
      ready ? this.onChain() : null,
      ready ? this.authorized(this.address) : true,
      read<bigint | null | undefined>(this.wd.network, this.wd.config.contracts.policy, 'monthly_limit', { account: this.address }).catch(() => null),
      read<bigint>(this.wd.network, this.token, 'month_usage', { account: this.address, flow: 0 }).catch(() => 0n),
      read<bigint>(this.wd.network, this.token, 'month_usage', { account: this.address, flow: 1 }).catch(() => 0n),
    ]);
    return {
      address: this.address,
      ready,
      paymentsEnabled: Boolean(onChain),
      blocked: auth === false,
      monthlyLimit: limit === null || limit === undefined ? null : BigInt(limit),
      movedInThisMonth: BigInt(usedIn ?? 0),
      movedOutThisMonth: BigInt(usedOut ?? 0),
    };
  }

  /** The private balance, read with this person's keys, and the public one. */
  async balance(): Promise<Balance> {
    const [v, pub] = await Promise.all([this.view(), this.publicBalance()]);
    return { available: v.state.spend.v, incoming: v.state.receive.v, public: pub, paymentsEnabled: Boolean(v.onChain), inSync: v.inSync };
  }

  /** Everything the account did, newest first, with amounts opened by this person's keys. */
  async activity(): Promise<Activity[]> {
    const v = await this.view();
    return v.history.map((h) => ({ id: h.id, at: h.at, tx: h.tx, kind: KIND[h.kind], amount: h.amount, counterparty: h.counterparty }));
  }

  /**
   * What the holder must be told: warrants filed about this account and their
   * outcome, and blocks. Show these to the person.
   */
  async notices(): Promise<Notice[]> {
    return (await this.wd.api<{ notices: Notice[] }>(`/v1/client/accounts/${this.address}/notices`)).notices;
  }

  // ------------------------------------------------------------ acting

  /** Signs a call with the passkey (one prompt per signature) and has Warrant Desk pay for it. */
  private async relay(call: Call, onStep?: OnStep): Promise<Transaction> {
    const body = { contract: call.contract, fn: call.fn, args: call.args.map((a: xdr.ScVal) => a.toXDR('base64')) };
    const prep = await this.wd.api<{ auth: string[]; latestLedger: number; validUntilLedger: number }>('/v1/client/relay/prepare', body);
    this.verifier ??= signerVerifier(this.wd.network, this.address, this.keyData);
    this.verifier.catch(() => (this.verifier = undefined));
    const verifier = await this.verifier;
    onStep?.('signing');
    const auth: string[] = [];
    for (const e of prep.auth) {
      const entry = xdr.SorobanAuthorizationEntry.fromXDR(e, 'base64');
      const signed = await signWithPasskey(
        entry,
        { account: this.address, verifier, keyData: this.keyData },
        async (challenge) => {
          const r = (await usePasskey(challenge, [this.credentialId], false)).response;
          return { authenticatorData: new Uint8Array(r.authenticatorData), clientDataJSON: new Uint8Array(r.clientDataJSON), signature: new Uint8Array(r.signature) };
        },
        prep.validUntilLedger,
        this.wd.config.networkPassphrase,
      );
      auth.push(signed.toXDR('base64'));
    }
    onStep?.('sending');
    const r = await this.wd.api<Transaction & { returnValue?: string }>('/v1/client/relay/submit', { ...body, auth });
    onStep?.('done');
    return { hash: r.hash, ledger: r.ledger, feeCharged: r.feeCharged };
  }

  /**
   * Turns on private payments: publishes the account's encryption key, so
   * others can pay it privately. Proves it in the browser (a few seconds),
   * then asks for the passkey once.
   */
  async enablePayments(onStep?: OnStep): Promise<Transaction | null> {
    onStep?.('checking');
    if (await this.onChain()) {
      onStep?.('done');
      return null;
    }
    const k = await this.privateKeys();
    onStep?.('proving');
    const proof = await (await this.wd.getProver()).prove('register', registerInputs(k, this.address));
    return this.relay(this.calls.register(this.address, this.wd.config.auditorId, registerPayload(k), proof), onStep);
  }

  private async limitIn(amount: bigint): Promise<bigint> {
    const [limit, used] = await Promise.all([
      read<bigint | undefined | null>(this.wd.network, this.wd.config.contracts.policy, 'monthly_limit', { account: this.address }),
      read<bigint>(this.wd.network, this.token, 'month_usage', { account: this.address, flow: 0 }),
    ]);
    if (limit === undefined || limit === null) return amount;
    const left = BigInt(limit) - BigInt(used);
    return left <= 0n ? 0n : left < amount ? left : amount;
  }

  /**
   * Makes public USDC on the account private: moves it in, then accepts it
   * into the spendable balance (two passkey prompts). Without `amount`, all
   * of it, up to this month's limit. Moving in is public, like any deposit.
   */
  async moveIn(amount?: Amount, onStep?: OnStep): Promise<{ moved: bigint }> {
    onStep?.('checking');
    if (!(await this.onChain())) throw new WarrantDeskError('payments_off', 'Turn on private payments first (enablePayments).');
    if ((await this.authorized(this.address)) === false) throw new WarrantDeskError('blocked', 'This account is blocked, so money cannot move in.');
    const pub = await this.publicBalance();
    const want = amount === undefined ? pub : toUnits(amount);
    if (want <= 0n) return { moved: 0n };
    if (want > pub) throw new WarrantDeskError('insufficient_funds', `The account holds ${formatUsdc(pub)} public USDC.`);
    const moved = await this.limitIn(want);
    if (moved === 0n) throw new WarrantDeskError('over_limit', 'This month’s limit for moving money in is used up. Verified accounts have no limit.');
    await this.relay(this.calls.deposit(this.address, this.address, moved), onStep);
    onStep?.('accepting');
    await this.relay(this.calls.merge(this.address), onStep);
    return { moved };
  }

  /** Accepts private payments received into the spendable balance (one passkey prompt). */
  async acceptIncoming(onStep?: OnStep): Promise<Transaction | null> {
    onStep?.('checking');
    const v = await this.freshView();
    if (v.state.receive.v === 0n) {
      onStep?.('done');
      return null;
    }
    onStep?.('accepting');
    return this.relay(this.calls.merge(this.address), onStep);
  }

  private async spendable(amount: bigint, onStep?: OnStep): Promise<WalletState> {
    let v = await this.freshView();
    if (amount > v.state.spend.v && amount <= v.state.spend.v + v.state.receive.v) {
      onStep?.('accepting');
      await this.relay(this.calls.merge(this.address));
      v = await this.freshView();
    }
    if (amount > v.state.spend.v) throw new WarrantDeskError('insufficient_funds', `Only ${formatUsdc(v.state.spend.v)} USDC is available.`);
    return v.state;
  }

  private async checkParties(to: string) {
    const [mine, theirs] = await Promise.all([this.authorized(this.address), this.authorized(to)]);
    if (mine === false) throw new WarrantDeskError('blocked', 'This account is blocked, so it cannot send. Nothing was sent.');
    if (theirs === false) throw new WarrantDeskError('recipient_blocked', 'That account is blocked, so it cannot receive. Nothing was sent.');
  }

  /**
   * Pays another Warrant Desk account privately: the amount is encrypted
   * on-chain, readable by the two of you (and, under a warrant, by its
   * authority). Takes a few seconds to prove, then one passkey prompt.
   */
  async pay(to: string, amount: Amount, onStep?: OnStep): Promise<Transaction> {
    const units = toUnits(amount);
    if (units <= 0n) throw new WarrantDeskError('bad_request', 'Pay more than zero.');
    if (!/^C[A-Z2-7]{55}$/.test(to)) throw new WarrantDeskError('bad_request', 'Private payments go to a Warrant Desk account address (C…).');
    if (to === this.address) throw new WarrantDeskError('bad_request', 'An account cannot pay itself.');
    onStep?.('checking');
    await this.checkParties(to);
    const recipient = await this.onChain(to);
    if (!recipient) throw new WarrantDeskError('recipient_not_ready', 'That account has not turned on private payments yet.');
    const auditor = await this.wd.auditorKey();
    const state = await this.spendable(units, onStep);
    const k = await this.privateKeys();
    const built = buildTransfer(k, state, units, { pvk: pointFromBytes(recipient.pvk), auditorKey: auditor }, auditor);
    onStep?.('proving');
    const proof = await (await this.wd.getProver()).prove('transfer', built.inputs);
    return this.relay(this.calls.transfer(this.address, to, built.payload, proof), onStep);
  }

  /**
   * Moves USDC out of the private balance to a public Stellar address (G… or
   * C…), this account's own included. The amount is public, like any withdrawal.
   */
  async withdraw(to: string, amount: Amount, onStep?: OnStep): Promise<Transaction> {
    const units = toUnits(amount);
    if (units <= 0n) throw new WarrantDeskError('bad_request', 'Withdraw more than zero.');
    if (!/^[GC][A-Z2-7]{55}$/.test(to)) throw new WarrantDeskError('bad_request', 'That is not a Stellar address.');
    onStep?.('checking');
    await this.checkParties(to);
    const auditor = await this.wd.auditorKey();
    const state = await this.spendable(units, onStep);
    const k = await this.privateKeys();
    const built = buildWithdraw(k, state, units, auditor);
    onStep?.('proving');
    const proof = await (await this.wd.getProver()).prove('withdraw', built.inputs);
    return this.relay(this.calls.withdraw(this.address, to, units, built.payload, proof), onStep);
  }

  /** Test mode only: sends the account 10 test USDC, once a day, and waits until it arrives. */
  async faucet(): Promise<{ amount: bigint; hash: string }> {
    if (!this.wd.config.faucet) throw new WarrantDeskError('forbidden', 'Test USDC exists only in test mode.');
    const before = await this.publicBalance();
    const r = await this.wd.api<{ hash: string; amount: string }>(`/v1/client/accounts/${this.address}/faucet`, {});
    for (let i = 0; i < 20 && (await this.publicBalance()) <= before; i++) await pause(1500);
    return { amount: BigInt(r.amount), hash: r.hash };
  }
}
