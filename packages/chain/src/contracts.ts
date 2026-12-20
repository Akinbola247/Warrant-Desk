/**
 * Calling Warrant Desk's contracts. Clients are built from the contract spec
 * stored on-chain, so arguments are plain JS values.
 */
import { Account, Contract, Horizon, Keypair, TransactionBuilder, contract, rpc, xdr } from '@stellar/stellar-sdk';

export interface Network {
  rpcUrl: string;
  networkPassphrase: string;
}

export type Client = contract.Client & Record<string, (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>>;

/**
 * How long one request to Stellar may take. Without a limit, a connection that
 * died without closing waits for the operating system to give up, which can
 * take ten minutes; with one, the request fails and is asked again.
 */
export const RPC_TIMEOUT_MS = 30_000;

export const rpcServer = (net: Network) => new rpc.Server(net.rpcUrl, { timeout: RPC_TIMEOUT_MS });

/** A Horizon client with the same limit. Submitting keeps the SDK's own, longer one. */
export function horizonServer(url: string): Horizon.Server {
  const server = new Horizon.Server(url);
  server.httpClient.defaults.timeout = RPC_TIMEOUT_MS;
  return server;
}

const cache = new Map<string, Promise<Client>>();

/** A client that signs with `signer` (a service key), or read-only without one. */
export function client(net: Network, contractId: string, signer?: Keypair): Promise<Client> {
  const key = `${contractId}:${signer?.publicKey() ?? 'ro'}`;
  let c = cache.get(key);
  if (!c) {
    const opts: contract.ClientOptions = {
      contractId,
      rpcUrl: net.rpcUrl,
      server: rpcServer(net),
      networkPassphrase: net.networkPassphrase,
      publicKey: signer?.publicKey(),
      ...(signer ? contract.basicNodeSigner(signer, net.networkPassphrase) : {}),
    };
    c = contract.Client.from(opts) as Promise<Client>;
    cache.set(key, c);
    // A contract that does not exist yet must be retried later, not cached as missing.
    c.catch(() => cache.delete(key));
  }
  return c;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the RPC answers when it is shedding load, rather than judging the request. */
function shedding(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; response?: { status?: number } } | null;
  return e?.code === -32004 || e?.response?.status === 429 || e?.response?.status === 503 || /queue full|retry later/i.test(String(e?.message ?? ''));
}

/** Whether the RPC gave no answer at all, or was too busy to: it says nothing about the request. */
export function unanswered(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; response?: { status?: number } } | null;
  const status = e?.response?.status;
  return shedding(err) || (status !== undefined && status >= 500)
    || (status === undefined && (/^(fetch failed|failed to fetch|network ?error|load failed|timeout)/i.test(String(e?.message ?? '')) || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNABORTED'].includes(String(e?.code))));
}

/**
 * Asks the RPC again when it did not answer. Only for requests that are
 * harmless to repeat: simulations, reads, and sending one signed transaction
 * (the network accepts the same one only once).
 */
export async function patiently<T>(ask: () => Promise<T>, waits = [300, 900, 2000]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await ask();
    } catch (err) {
      if (i >= waits.length || !unanswered(err)) throw err;
      await pause(waits[i] * (0.75 + Math.random() / 2));
    }
  }
}

/** A contract call that failed, with the contract's error code when it has one. */
export class ChainError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Throws on a failed simulation or an `Err` result; the SDK returns those instead of throwing. */
function check<T>(method: string, tx: contract.AssembledTransaction<unknown>): T {
  const sim = tx.simulation;
  if (sim && rpc.Api.isSimulationError(sim)) {
    const code = /Error\(Contract, #(\d+)\)/.exec(sim.error)?.[1];
    throw new ChainError(`${method} failed: ${sim.error.split('\n')[0]}`, code ? Number(code) : undefined);
  }
  const r = tx.result as { isErr?: () => boolean; unwrapErr?: () => { message?: string } };
  if (r && typeof r.isErr === 'function' && r.isErr()) {
    throw new ChainError(`${method} failed: ${r.unwrapErr?.().message || 'contract error'}`);
  }
  return tx.result as T;
}

/** Simulates a call and returns its result. */
export async function read<T>(net: Network, contractId: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
  const c = await client(net, contractId);
  return check<T>(method, await patiently(() => c[method](args)));
}

/** Signs and submits a call; resolves to the call's return value once applied. */
export async function invoke<T>(
  net: Network,
  contractId: string,
  signer: Keypair,
  method: string,
  args: Record<string, unknown> = {},
): Promise<{ result: T; txHash: string }> {
  const c = await client(net, contractId, signer);
  const tx = await patiently(() => c[method](args));
  check(method, tx);
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash ?? '';
  return { result: sent.result as T, txHash: hash };
}

/**
 * Simulates a call as `signer` would make it, authorization included, and
 * returns its result without signing or sending anything.
 */
export async function preview<T>(net: Network, contractId: string, signer: Keypair, method: string, args: Record<string, unknown> = {}): Promise<T> {
  const c = await client(net, contractId, signer);
  return check<T>(method, await patiently(() => c[method](args)));
}


/**
 * Simulates a call from raw arguments, for contracts without an on-chain
 * spec (the Stellar Asset Contract): no signature, no fee, nothing sent.
 */
export async function simulate(net: Network, contractId: string, method: string, args: xdr.ScVal[]): Promise<xdr.ScVal | undefined> {
  const server = rpcServer(net);
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: net.networkPassphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await patiently(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) {
    const code = /Error\(Contract, #(\d+)\)/.exec(sim.error)?.[1];
    throw new ChainError(`${method} failed: ${sim.error.split('\n')[0]}`, code ? Number(code) : undefined);
  }
  return sim.result?.retval;
}
