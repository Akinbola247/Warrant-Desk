/**
 * UltraHonk proving with the pinned toolchain (noir_js 1.0.0-beta.11,
 * bb.js 0.87.0), Keccak transcript, non-zk flavour: the only proofs the
 * on-chain verifier accepts (circuits/oz/vks/README.md#proving).
 */
import { UltraHonkBackend } from '@aztec/bb.js';
import { type CompiledCircuit, Noir } from '@noir-lang/noir_js';
import { type Point, toHex32, xy } from './crypto.js';
import type { AccountKeys } from './keys.js';
import { addressToField } from './crypto.js';

export type CircuitName = 'register' | 'withdraw' | 'transfer';

export interface Proof {
  proof: Uint8Array;
  /** Public inputs as the contract assembles them: 32-byte big-endian fields. */
  publicInputs: Uint8Array;
}

export class Prover {
  private backends = new Map<CircuitName, UltraHonkBackend>();

  constructor(
    private readonly circuits: Record<CircuitName, CompiledCircuit>,
    private readonly threads = 1,
  ) {}

  private backend(name: CircuitName): UltraHonkBackend {
    let b = this.backends.get(name);
    if (!b) {
      b = new UltraHonkBackend(this.circuits[name].bytecode, { threads: this.threads });
      this.backends.set(name, b);
    }
    return b;
  }

  async prove(name: CircuitName, inputs: Record<string, string>): Promise<Proof> {
    const { witness } = await new Noir(this.circuits[name]).execute(inputs);
    const p = await this.backend(name).generateProof(witness, { keccak: true });
    return { proof: p.proof, publicInputs: concatFields(p.publicInputs) };
  }

  /** Local check before submitting; the chain checks again. */
  async verify(name: CircuitName, proof: Proof): Promise<boolean> {
    const publicInputs = splitFields(proof.publicInputs);
    return this.backend(name).verifyProof({ proof: proof.proof, publicInputs }, { keccak: true });
  }

  async destroy(): Promise<void> {
    await Promise.all([...this.backends.values()].map((b) => b.destroy()));
    this.backends.clear();
  }
}

export function concatFields(fields: string[]): Uint8Array {
  const out = new Uint8Array(fields.length * 32);
  fields.forEach((f, i) => {
    const hex = BigInt(f).toString(16).padStart(64, '0');
    for (let j = 0; j < 32; j++) out[i * 32 + j] = parseInt(hex.slice(j * 2, j * 2 + 2), 16);
  });
  return out;
}

export function splitFields(b: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < b.length; i += 32) {
    out.push('0x' + Array.from(b.subarray(i, i + 32), (x) => x.toString(16).padStart(2, '0')).join(''));
  }
  return out;
}

const pt = (p: Point) => {
  const { x, y } = xy(p);
  return [toHex32(x), toHex32(y)] as const;
};

/** Witness for the register circuit (R1–R5). */
export function registerInputs(k: AccountKeys, account: string): Record<string, string> {
  const [y_x, y_y] = pt(k.Y);
  const [pvk_x, pvk_y] = pt(k.PVK);
  return {
    sk: toHex32(k.sk),
    y_x,
    y_y,
    pvk_x,
    pvk_y,
    addr_f: toHex32(k.addrF),
    _acct_f: toHex32(addressToField(account)),
  };
}
