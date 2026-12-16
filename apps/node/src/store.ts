/**
 * The node's state, encrypted at rest (AES-256-GCM under STATE_KEY) and
 * written atomically. It holds the node's key share: losing STATE_KEY and the
 * data directory together loses the share; the council then needs a refresh.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gcm } from '@noble/ciphers/aes.js';

/** This node's dealing for a round (hex scalars and points). Wiped when the round ends. */
export interface Dealt {
  coefficients: [string, string];
  commitments: [string, string];
}

/** A verified share received from a dealer. */
export interface Received {
  share: string;
  commitments: [string, string];
}

export interface StoredDisclosure {
  scopeHash: string;
  partialsHash: string;
  eventCount: number;
  box: unknown;
  at: number;
  attestTx?: string;
  /** For a sealed warrant: the opening, so the node can unseal it when the embargo ends. */
  opening?: { subject: string; salt: string };
  embargoUntil: number;
  revealTx?: string;
}

export interface NodeState {
  /** The share in force, with the registry epoch it belongs to (hex scalar). */
  share?: { epoch: number; value: string };
  /** The share from a finished round, posted on-chain, waiting to take effect. */
  pending?: { round: string; epoch: number; value: string; postTx?: string };
  dealings: Record<string, Dealt>;
  received: Record<string, Record<string, Received>>;
  /** By warrant id. */
  disclosures: Record<string, StoredDisclosure>;
  /** `${warrant}:${code}` → transaction of the on-chain refusal. */
  refusals: Record<string, string>;
}

const empty = (): NodeState => ({ dealings: {}, received: {}, disclosures: {}, refusals: {} });

export class Store {
  private readonly file: string;

  constructor(
    dir: string,
    private readonly key: Uint8Array,
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, 'state.enc');
  }

  load(): NodeState {
    if (!existsSync(this.file)) return empty();
    const raw = readFileSync(this.file);
    const plain = gcm(this.key, raw.subarray(0, 12)).decrypt(raw.subarray(12));
    return { ...empty(), ...JSON.parse(Buffer.from(plain).toString('utf8')) };
  }

  save(s: NodeState): void {
    const nonce = randomBytes(12);
    const ct = gcm(this.key, nonce).encrypt(Buffer.from(JSON.stringify(s)));
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, Buffer.concat([nonce, ct]), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  update<T>(fn: (s: NodeState) => T): T {
    const s = this.load();
    const out = fn(s);
    this.save(s);
    return out;
  }
}
