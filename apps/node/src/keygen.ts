/**
 * Generates a custodian node's keys. The node address goes to the operator
 * (it is recorded on-chain for the seat); the two secrets go into the node's
 * environment and a backup, and nowhere else.
 */
import { randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';

const key = Keypair.random();
console.log(`Node address (send to the operator):\n  ${key.publicKey()}\n`);
console.log('Secrets (store in the node environment and an offline backup only):');
console.log(`  NODE_SECRET=${key.secret()}`);
console.log(`  STATE_KEY=${randomBytes(32).toString('hex')}`);
console.log('\nThe node address needs a little XLM to pay fees for posting key shares and attestations.');
