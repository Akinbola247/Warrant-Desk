/**
 * Configuration from the environment, validated once at start-up.
 * Integrations that need credentials (Self, SMTP, service signing keys) are
 * optional: when absent, their endpoints answer 503 "not configured" rather
 * than pretending to work.
 */
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { type Deployment, deployment } from '@warrant-desk/chain';
import { z } from 'zod';

const env = z.object({
  DATABASE_URL: z.string().url(),
  WD_NETWORK: z.string().default('testnet'),
  PORT: z.coerce.number().default(8080),
  /** The web app's origin, e.g. https://app.warrantdesk.org. WebAuthn binds to it. */
  PUBLIC_ORIGIN: z.string().url(),
  RP_NAME: z.string().default('Warrant Desk'),
  SESSION_TTL_DAYS: z.coerce.number().default(30),
  INDEXER_ENABLED: z.enum(['true', 'false']).default('true'),
  INDEXER_INTERVAL_MS: z.coerce.number().default(5000),

  /** Self (self.xyz) API key: sk_test_… verifies mock documents, sk_live_… real ones. */
  SELF_API_KEY: z.string().optional(),
  /** The deployed Pre-KYC flow people are sent to. */
  SELF_FLOW_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().uuid().optional()),
  /** Signing secret (whsec_…) of the webhook pointing at /webhooks/self. */
  SELF_WEBHOOK_SECRET: z.string().optional(),
  SELF_BASE_URL: z.string().url().default('https://edge.dashboard.self.xyz'),

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),

  /** Secret of the policy's `kyc` role holder. */
  KYC_SERVICE_SECRET: z.string().optional(),
  /** Secret of the registry's `operator` role holder. */
  OPERATOR_SECRET: z.string().optional(),
  /** Secret of the registry admin: seats custodians while the council forms. */
  ADMIN_SECRET: z.string().optional(),
  /** Secret of the policy's compliance desk: keeps the deny list. */
  COMPLIANCE_DESK_SECRET: z.string().optional(),
  /** Comma-separated secrets of the relayer channel accounts (deployment `roles.relayers`). */
  RELAYER_SECRETS: z.string().optional(),
  /** Built web app (apps/web/dist). When set, the API serves it on the same origin and itself under /api. */
  WEB_DIST: z.string().optional(),
  /** The packed SDKs (scripts/pack-sdks.mjs), served at /sdk. Defaults to the repository's dist/sdk. */
  SDK_DIST: z.string().optional(),
  /** Room for all encrypted documents together, in MB. Keep it well under the database volume. */
  DOCUMENTS_MAX_MB: z.coerce.number().positive().default(400),
});

export interface Config {
  databaseUrl: string;
  port: number;
  origin: string;
  rpId: string;
  rpName: string;
  sessionTtlDays: number;
  indexer: { enabled: boolean; intervalMs: number };
  /** Directory of the built web app, served at / with the API under /api. */
  webDist?: string;
  /** Directory of the packed SDK tarballs, served at /sdk. */
  sdkDist?: string;
  documentsMaxBytes: number;
  chain: Deployment;
  self?: { apiKey: string; flowId: string; webhookSecret?: string; baseUrl: string };
  smtp?: { url: string; from: string };
  keys: { kyc?: Keypair; operator?: Keypair; admin?: Keypair; desk?: Keypair; relayers: Keypair[] };
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const e = env.parse(source);
  const origin = new URL(e.PUBLIC_ORIGIN);
  const chain = deployment(e.WD_NETWORK);
  const kyc = e.KYC_SERVICE_SECRET ? Keypair.fromSecret(e.KYC_SERVICE_SECRET) : undefined;
  const operator = e.OPERATOR_SECRET ? Keypair.fromSecret(e.OPERATOR_SECRET) : undefined;
  if (kyc && kyc.publicKey() !== chain.roles.kycService) {
    throw new Error(`KYC_SERVICE_SECRET is not the policy's kyc service (${chain.roles.kycService})`);
  }
  const admin = e.ADMIN_SECRET ? Keypair.fromSecret(e.ADMIN_SECRET) : undefined;
  const desk = e.COMPLIANCE_DESK_SECRET ? Keypair.fromSecret(e.COMPLIANCE_DESK_SECRET) : undefined;
  if (admin && admin.publicKey() !== chain.roles.admin) throw new Error(`ADMIN_SECRET is not the deployment admin (${chain.roles.admin})`);
  if (desk && desk.publicKey() !== chain.roles.complianceDesk) {
    throw new Error(`COMPLIANCE_DESK_SECRET is not the policy's compliance desk (${chain.roles.complianceDesk})`);
  }
  const relayers = (e.RELAYER_SECRETS ?? '').split(',').filter(Boolean).map((s) => Keypair.fromSecret(s.trim()));
  for (const r of relayers) {
    if (!chain.roles.relayers.includes(r.publicKey())) throw new Error(`relayer ${r.publicKey()} is not one of the deployment's channels`);
  }
  if (operator && operator.publicKey() !== chain.roles.operator) {
    throw new Error(`OPERATOR_SECRET is not the registry's operator (${chain.roles.operator})`);
  }
  const self = e.SELF_API_KEY && e.SELF_FLOW_ID
    ? { apiKey: e.SELF_API_KEY, flowId: e.SELF_FLOW_ID, webhookSecret: e.SELF_WEBHOOK_SECRET || undefined, baseUrl: e.SELF_BASE_URL }
    : undefined;
  return {
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    origin: origin.origin,
    rpId: origin.hostname,
    rpName: e.RP_NAME,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    indexer: { enabled: e.INDEXER_ENABLED === 'true', intervalMs: e.INDEXER_INTERVAL_MS },
    webDist: e.WEB_DIST,
    sdkDist: e.SDK_DIST ?? fileURLToPath(new URL('../../../dist/sdk', import.meta.url)),
    documentsMaxBytes: e.DOCUMENTS_MAX_MB * 1024 * 1024,
    chain,
    self,
    smtp: e.SMTP_URL && e.MAIL_FROM ? { url: e.SMTP_URL, from: e.MAIL_FROM } : undefined,
    keys: { kyc, operator, admin, desk, relayers },
  };
}
