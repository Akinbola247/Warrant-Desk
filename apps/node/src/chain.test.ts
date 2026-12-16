/** Against the testnet deployment: the live adapters read what the contracts hold. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { ChainError, deployment } from '@warrant-desk/chain';
import { initCrypto } from '@warrant-desk/sdk';
import { beforeAll, describe, expect, it } from 'vitest';
import { currentRound } from './dkg.js';
import { EventIndex } from './eventIndex.js';
import { ChainRegistry } from './registry.js';

const net = deployment('testnet');
const reg = new ChainRegistry(net, Keypair.random());

beforeAll(() => initCrypto());

describe('testnet', () => {
  it('reads the council while it is forming', async () => {
    const phase = await reg.phase();
    expect([0, 1, 2]).toContain(phase);
    if (phase === 0) {
      expect(await reg.epoch()).toBe(0);
      const seats = await Promise.all([1, 2, 3].map((s) => reg.custodian(s)));
      if (seats.some((c) => !c?.accepted)) expect(await currentRound(reg)).toBeUndefined();
    }
  }, 60_000);

  it('reports a missing warrant with the registry’s error code', async () => {
    const err = await reg.warrant(999_999n).catch((e) => e);
    expect(err).toBeInstanceOf(ChainError);
    expect((err as ChainError).code).toBe(320);
  }, 60_000);

  it('indexes the token from its first ledger', async () => {
    const index = new EventIndex(mkdtempSync(join(tmpdir(), 'wd-index-')), net.startLedger);
    await index.sync(net);
    expect(index.state.cursor).toBeTruthy();
    expect(index.state.syncedAt).toBeGreaterThan(Date.now() / 1000 - 120);
  }, 300_000);
});
