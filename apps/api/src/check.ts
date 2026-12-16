/**
 * Checks the integrations' credentials against the real services, without
 * changing anything:
 *   pnpm --filter api check [--to you@example.org]
 * Self: reading a session that cannot exist must be refused with 404 (the key
 * is accepted), not 401 (it is not). SMTP: logs in to the server; with --to,
 * sends one message.
 */
import './envFile.js';
import { parseArgs } from 'node:util';
import nodemailer from 'nodemailer';
import { loadConfig } from './config.js';
import { Self, SelfApiError } from './self.js';

const { values } = parseArgs({ options: { to: { type: 'string' } } });
const cfg = loadConfig({
  DATABASE_URL: 'postgres://unused@localhost/unused',
  PUBLIC_ORIGIN: 'http://localhost:5179',
  ...process.env,
});
let failed = false;
const ok = (m: string) => console.log(`  ✓ ${m}`);
const bad = (m: string) => {
  failed = true;
  console.log(`  ✗ ${m}`);
};

console.log('Identity verification (Self)');
const e = process.env;
if (!cfg.self) {
  bad(`not configured: set ${['SELF_API_KEY', 'SELF_FLOW_ID'].filter((k) => !e[k]).join(', ')}`);
} else {
  const self = new Self(cfg.self);
  try {
    await self.session('00000000-0000-4000-8000-000000000000');
    bad('Self answered for a session that cannot exist; check SELF_BASE_URL');
  } catch (err) {
    if (err instanceof SelfApiError && err.status === 404) ok(`API key accepted (${self.environment === 'live' ? 'LIVE: real documents' : 'test: mock documents'})`);
    else bad(`API key refused: ${(err as Error).message}`);
  }
  ok(`flow ${cfg.self.flowId} (its rules are set in the Self dashboard; it must reveal Issuing state)`);
  if (!cfg.self.webhookSecret) bad('SELF_WEBHOOK_SECRET not set: results cannot be approved until it is');
  else if (!cfg.self.webhookSecret.startsWith('whsec_')) bad('SELF_WEBHOOK_SECRET should start with whsec_');
  else ok('webhook secret present');
}

console.log('Email (SMTP)');
if (!cfg.smtp) {
  bad(`not configured: set ${['SMTP_URL', 'MAIL_FROM'].filter((k) => !e[k]).join(', ')}`);
} else {
  const transport = nodemailer.createTransport(cfg.smtp.url);
  try {
    await transport.verify();
    ok(`logged in to ${new URL(cfg.smtp.url).host}`);
    if (values.to) {
      const info = await transport.sendMail({
        from: cfg.smtp.from,
        to: values.to,
        subject: 'Warrant Desk email check',
        text: 'This message confirms that Warrant Desk can send email from this server.',
      });
      ok(`sent to ${values.to} from ${cfg.smtp.from} (${info.response ?? 'accepted'})`);
    } else {
      console.log('    add --to <address> to send a test message');
    }
  } catch (err) {
    bad(`SMTP failed: ${(err as Error).message}`);
  }
}

process.exit(failed ? 1 : 0);
