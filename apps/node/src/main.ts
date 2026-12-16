import { initCrypto } from '@warrant-desk/sdk';
import { pino } from 'pino';
import { loadConfig } from './config.js';
import { EventIndex } from './eventIndex.js';
import { CustodianNode } from './node.js';
import { HttpPeers } from './peers.js';
import { ChainRegistry } from './registry.js';
import { buildServer } from './server.js';
import { Store } from './store.js';

async function main() {
  await initCrypto();
  const cfg = loadConfig();
  const log = pino({ base: { seat: cfg.seat } });
  const registry = new ChainRegistry(cfg.chain, cfg.key);
  const node = new CustodianNode(
    cfg.seat,
    cfg.key,
    registry,
    new Store(cfg.dataDir, cfg.stateKey),
    new EventIndex(cfg.dataDir, cfg.chain.startLedger),
    new HttpPeers(cfg.peers, cfg.seat),
    log,
    cfg.chain,
  );
  const app = await buildServer(node, { logger: log });

  const seated = await registry.custodian(cfg.seat);
  if (!seated) log.warn(`seat ${cfg.seat} is empty on ${registry.id}; waiting for the operator to seat this custodian`);
  else if (seated.node !== cfg.key.publicKey()) {
    throw new Error(`seat ${cfg.seat} belongs to node ${seated.node}, not ${cfg.key.publicKey()}`);
  }

  await app.listen({ port: cfg.port, host: '0.0.0.0' });
  let stopping = false;
  const loop = async () => {
    while (!stopping) {
      await node.tick();
      await new Promise((r) => setTimeout(r, cfg.tickMs));
    }
  };
  void loop();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, async () => {
      stopping = true;
      await app.close();
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
