import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-base';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initCrypto, pointToBytes } from './crypto.js';
import { keysFromPasskey, registerPayload } from './keys.js';
import { type CircuitName, Prover, registerInputs, splitFields } from './prover.js';

const circuit = (n: CircuitName) => JSON.parse(readFileSync(join(__dirname, `../circuits/${n}.json`), 'utf8'));
const deployment = JSON.parse(readFileSync(join(__dirname, '../../../deployments/testnet.json'), 'utf8'));
const prover = new Prover({ register: circuit('register'), withdraw: circuit('withdraw'), transfer: circuit('transfer') });

beforeAll(initCrypto);
afterAll(() => prover.destroy());

describe('register proof', () => {
  it('proves and verifies with the keccak non-zk flavour', async () => {
    const root = crypto.getRandomValues(new Uint8Array(32));
    const token = deployment.contracts.token;
    const account = Keypair.random().publicKey();
    const keys = keysFromPasskey(root, token, account);
    const proof = await prover.prove('register', registerInputs(keys, account));

    // The public inputs are exactly what the contract assembles: Y, PVK, addr_f, acct_f.
    const pi = splitFields(proof.publicInputs);
    expect(pi).toHaveLength(6);
    const { y, pvk } = registerPayload(keys);
    expect(proof.publicInputs.subarray(0, 64)).toEqual(y);
    expect(proof.publicInputs.subarray(64, 128)).toEqual(pvk);
    expect(await prover.verify('register', proof)).toBe(true);

    // Same keys again from the same passkey secret.
    expect(pointToBytes(keysFromPasskey(root, token, account).PVK)).toEqual(pvk);

    if (process.env.PROOF_OUT) {
      writeFileSync(process.env.PROOF_OUT, JSON.stringify({
        account,
        proof: Buffer.from(proof.proof).toString('hex'),
        publicInputs: Buffer.from(proof.publicInputs).toString('hex'),
      }));
    }
  }, 180_000);
});
