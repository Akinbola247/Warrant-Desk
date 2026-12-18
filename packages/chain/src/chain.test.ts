import { describe, expect, it } from 'vitest';
import { type ChainEvent, deployment, read, rpcServer, scanEvents } from './index.js';

const d = deployment('testnet');

describe('testnet', () => {
  it('reads registry state through the on-chain spec', async () => {
    // Forming (0), active (1) or resharing (2): the live council moves between them.
    expect([0, 1, 2]).toContain(await read<number>(d, d.contracts.registry, 'phase'));
    expect(await read<number>(d, d.contracts.registry, 'auditor_id')).toBe(1);
    const limits = await read<{ basic_monthly: bigint }>(d, d.contracts.policy, 'limits');
    expect(limits.basic_monthly).toBe(10_000_000_000n);
  }, 60_000);

  it('decodes the registry deployment events', async (ctx) => {
    const server = rpcServer(d);
    const { oldestLedger } = await server.getHealth();
    // RPC keeps about seven days of events; once the deployment is older,
    // its setup events are gone and there is nothing to decode.
    if (d.startLedger < oldestLedger) ctx.skip();
    const events: ChainEvent[] = [];
    for await (const page of scanEvents(server, [d.contracts.registry], { startLedger: oldestLedger })) events.push(...page.events);
    const profile = events.find((e) => e.name === 'profile_set');
    expect(profile?.topics[0]).toBe('baseline');
    expect(Object.keys(profile!.data)).toContain('rules');
  }, 180_000);
});

describe('failed calls', () => {
  it('throw with the contract error code', async () => {
    const { ChainError } = await import('./contracts.js');
    // Revoking an address that was never verified: PolicyError::NotVerified (#101).
    const err: { code?: number } = await read<never>(d, d.contracts.policy, 'revoke', {
      account: d.roles.admin, reason: 'test', operator: d.roles.kycService,
    }).catch((e: unknown) => e as { code?: number });
    expect(err).toBeInstanceOf(ChainError);
    expect(err.code).toBe(101);
  }, 60_000);
});
