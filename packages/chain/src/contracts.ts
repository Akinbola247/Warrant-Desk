/**
 * Calling Warrant Desk's contracts. Clients are built from the contract spec
 * stored on-chain, so arguments are plain JS values.
 */
import { Account, Contract, Keypair, TransactionBuilder, contract, rpc, xdr } from '@stellar/stellar-sdk';

export interface Network {
  rpcUrl: string;
  networkPassphrase: string;
}

export type Client = contract.Client & Record<string, (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>>;

const cache = new Map<string, Promise<Client>>();

/** A client that signs with `signer` (a service key), or read-only without one. */
export function client(net: Network, contractId: string, signer?: Keypair): Promise<Client> {
  const key = `${contractId}:${signer?.publicKey() ?? 'ro'}`;
  let c = cache.get(key);
  if (!c) {
    const opts: contract.ClientOptions = {
      contractId,
      rpcUrl: net.rpcUrl,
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
  return check<T>(method, await c[method](args));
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
  const tx = await c[method](args);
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
  return check<T>(method, await c[method](args));
}

export const rpcServer = (net: Network) => new rpc.Server(net.rpcUrl);

/**
 * Simulates a call from raw arguments, for contracts without an on-chain
 * spec (the Stellar Asset Contract): no signature, no fee, nothing sent.
 */
export async function simulate(net: Network, contractId: string, method: string, args: xdr.ScVal[]): Promise<xdr.ScVal | undefined> {
  const server = new rpc.Server(net.rpcUrl);
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: net.networkPassphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    const code = /Error\(Contract, #(\d+)\)/.exec(sim.error)?.[1];
    throw new ChainError(`${method} failed: ${sim.error.split('\n')[0]}`, code ? Number(code) : undefined);
  }
  return sim.result?.retval;
}
