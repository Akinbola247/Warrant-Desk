import { Keypair } from '@stellar/stellar-sdk';
import { type Deployment, deployment } from '@warrant-desk/chain';
import { z } from 'zod';

const env = z.object({
  /** This node's seat on the council: 1, 2 or 3. */
  SEAT: z.coerce.number().int().min(1).max(3),
  /** Secret of the node address recorded for the seat in the registry. */
  NODE_SECRET: z.string().startsWith('S'),
  /** 32-byte hex key that encrypts this node's state (its key share) at rest. */
  STATE_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  DATA_DIR: z.string().default('./data'),
  /** Other nodes' base URLs by seat, e.g. {"2":"https://node-b.example.org"}. */
  PEERS: z.string().transform((s) => z.record(z.string(), z.string().url()).parse(JSON.parse(s))),
  WD_NETWORK: z.string().default('testnet'),
  PORT: z.coerce.number().default(8090),
  TICK_MS: z.coerce.number().default(15_000),
});

export interface NodeConfig {
  seat: 1 | 2 | 3;
  key: Keypair;
  stateKey: Uint8Array;
  dataDir: string;
  peers: Record<number, string>;
  chain: Deployment;
  port: number;
  tickMs: number;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): NodeConfig {
  const e = env.parse(source);
  return {
    seat: e.SEAT as 1 | 2 | 3,
    key: Keypair.fromSecret(e.NODE_SECRET),
    stateKey: Uint8Array.from(Buffer.from(e.STATE_KEY, 'hex')),
    dataDir: e.DATA_DIR,
    peers: Object.fromEntries(Object.entries(e.PEERS).map(([k, v]) => [Number(k), v.replace(/\/$/, '')])),
    chain: deployment(e.WD_NETWORK),
    port: e.PORT,
    tickMs: e.TICK_MS,
  };
}
