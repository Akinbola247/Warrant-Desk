import './envFile.js';
import { Accounts } from './accounts.js';
import { Archive } from './archive.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { DepositIntake } from './depositIntake.js';
import { smtpMailer } from './mailer.js';
import { Kyc } from './kyc.js';
import { Notifier } from './notifier.js';
import { Relayer, warrantDeskPolicy } from './relayer.js';
import { buildServer } from './server.js';
import { Upkeep } from './upkeep.js';
import { DevAccounts } from './developers.js';
import { DevEvents } from './devEvents.js';

const cfg = loadConfig();
const db = connect(cfg.databaseUrl);
const applied = await migrate(db);
const mailer = smtpMailer(cfg.smtp);
const kyc = new Kyc(db, cfg);
const relayer = new Relayer(db, cfg.chain, cfg.keys.relayers, warrantDeskPolicy(db, cfg.chain));
const intake = new DepositIntake(db, cfg);
const notifier = new Notifier(db, mailer, cfg.chain.contracts.registry, cfg.chain.contracts.token, cfg.origin, cfg.chain.contracts.policy);
let log: { info(o: object, msg: string): void; error(o: object, msg: string): void } | undefined;
const devEvents = new DevEvents(db, cfg, { info: (o, m) => log?.info(o, m), error: (o, m) => log?.error(o, m) });
const app = await buildServer({ db, cfg, mailer, kyc, relayer, intake, notifier, devEvents });
log = app.log;
intake.setLogger(app.log);
const devAccounts = new DevAccounts(db, cfg, relayer, devEvents.emit, app.log);
const accounts = new Accounts(db, cfg, relayer, kyc, app.log, intake);
if (relayer.configured) {
  const deploy = () =>
    Promise.all([
      accounts.deployPending().catch((err) => app.log.error({ err }, 'account deployment pass failed')),
      devAccounts.deployPending().catch((err) => app.log.error({ err }, 'app account deployment pass failed')),
    ]);
  void deploy();
  setInterval(deploy, 15_000);
  // Contract instances and code expire unless someone pays their rent.
  new Upkeep(db, cfg.chain, relayer).start(6 * 3_600_000, (msg, detail) =>
    detail instanceof Error ? app.log.error({ err: detail }, msg) : app.log.info({ upkeep: detail }, msg),
  );
} else {
  app.log.warn('RELAYER_SECRETS not set: accounts stay pending, nothing is relayed, and contracts are not kept alive');
}
if (applied.length) app.log.info({ applied }, 'migrations applied');
if (cfg.keys.kyc) {
  // People verified before the basic tier was retired still carry its monthly limit on-chain.
  const raise = async (): Promise<void> => {
    const r = await kyc.raiseBasic();
    if (r.raised || r.failed) app.log.info(r, 'verified people moved to the unlimited tier');
    if (r.failed) setTimeout(() => void raise().catch(() => undefined), 10 * 60_000);
  };
  void raise().catch((err) => app.log.error({ err }, 'moving verified people to the unlimited tier failed'));
}
if (kyc.self) {
  // Outcomes arrive by webhook; this keeps open sessions' status current meanwhile.
  setInterval(() => kyc.refreshOpen().catch((err) => app.log.error({ err }, 'verification refresh failed')), 30_000);
  if (!cfg.self?.webhookSecret) app.log.warn('SELF_WEBHOOK_SECRET not set: verifications cannot be approved until it is');
}

const archive = new Archive(db, cfg.chain, notifier.onEvents);
if (cfg.indexer.enabled) {
  archive.run(cfg.indexer.intervalMs, (msg, err) => (err ? app.log.error({ err }, msg) : app.log.info(msg)));
  setInterval(() => notifier.retryEmails().catch((err) => app.log.error({ err }, 'email retry failed')), 60_000);
}
intake.start(20_000);
// Apps' events from the archive, and their webhook deliveries.
devEvents.run(3_000);

const shutdown = async () => {
  archive.stop();
  devEvents.stop();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: cfg.port, host: '0.0.0.0' });
