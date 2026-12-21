import type { IncomingMessage } from 'node:http';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { ChainError, read, unanswered } from '@warrant-desk/chain';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import { accessOf, checkMember, checkRules, keyDataOf, rulesHolding, stillMember } from './access.js';
import { Auth, AuthError, SESSION_COOKIE, newToken, sha256 } from './auth.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { Kyc, KycError } from './kyc.js';
import { SelfApiError, WebhookSignatureError } from './self.js';
import { Accounts } from './accounts.js';
import { jsonSafe } from './archive.js';
import type { DepositIntake } from './depositIntake.js';
import { BlockError, BlockRequests } from './blocks.js';
import { DOCUMENT_KINDS, DocumentError, Documents, MAX_FILE } from './documents.js';
import { Faucet, FaucetError } from './faucet.js';
import { type Mailer, NotConfigured } from './mailer.js';
import { Notifier } from './notifier.js';
import { offerNode } from './nodeOffer.js';
import { OperatorChain, OperatorError, type ProposalInput } from './operatorChain.js';
import { RegistryView } from './registryView.js';
import { RelayError, Relayer, warrantDeskPolicy } from './relayer.js';
import { APPROVAL_LEDGERS, ApprovalError, type ApprovalRow, Approvals } from './approvals.js';
import { ApplicationError, Applications } from './applications.js';
import { rewriteForWeb, serveWeb } from './web.js';
import { DevAccounts, DevApps, DevError } from './developers.js';
import { DevEvents } from './devEvents.js';
import { developerRoutes } from './devRoutes.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const email = z.string().email().max(254);
const name = z.string().trim().min(1).max(120);
const country = z.string().regex(/^[A-Z]{2}$/);

export interface Services {
  db: Db;
  cfg: Config;
  mailer: Mailer;
  kyc?: Kyc;
  relayer?: Relayer;
  intake?: DepositIntake;
  notifier?: Notifier;
  faucet?: Faucet;
  devEvents?: DevEvents;
}

export async function buildServer(s: Services) {
  const { db, cfg, mailer } = s;
  const auth = new Auth(db, cfg, mailer);
  const notifier = s.notifier ?? new Notifier(db, mailer, cfg.chain.contracts.registry, cfg.chain.contracts.token, cfg.origin, cfg.chain.contracts.policy);
  const kyc = s.kyc ?? new Kyc(db, cfg);
  const relayer = s.relayer ?? new Relayer(db, cfg.chain, cfg.keys.relayers, warrantDeskPolicy(db, cfg.chain));
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: true,
    bodyLimit: 1_000_000,
    ...(cfg.webDist ? { rewriteUrl: (req: IncomingMessage) => rewriteForWeb(req.url) } : {}),
  });
  if (cfg.webDist) serveWeb(app, cfg.webDist);
  const accounts = new Accounts(db, cfg, relayer, kyc, app.log, s.intake);
  const view = new RegistryView(db, cfg.chain.contracts.registry, cfg.chain.contracts.policy);
  const documents = new Documents(db, view, cfg.documentsMaxBytes);
  const blocks = new BlockRequests(db, view);
  const opChain = new OperatorChain(db, cfg);
  const faucet = s.faucet ?? new Faucet(db, cfg);
  // What a request that waited for approval leaves to record once its calls land.
  const afterApproval = async (row: ApprovalRow) => {
    const after = row.after as { kind: 'access'; body: AccessBody } | { kind: 'unaccess'; userId: string } | null;
    if (!after || !row.created_by) return;
    if (after.kind === 'access') await grantAccess(row.created_by, row.org_id, after.body);
    else await endAccess(row.created_by, row.org_id, after.userId);
  };
  const approvals = new Approvals(db, cfg, relayer, app.log, afterApproval);
  const devApps = new DevApps(db, cfg);
  const devEvents = s.devEvents ?? new DevEvents(db, cfg, app.log);
  const devAccounts = new DevAccounts(db, cfg, relayer, devEvents.emit, app.log);

  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  // Self's webhook is verified over its exact bytes.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      done(null, (body as Buffer).length ? JSON.parse((body as Buffer).toString('utf8')) : {});
    } catch (e) {
      done(new HttpError(400, 'invalid JSON'), undefined);
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: 'something in this form is missing or not valid', issues: err.issues });
    if (err instanceof OperatorError || err instanceof KycError || err instanceof DocumentError || err instanceof BlockError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof SelfApiError) {
      req.log.error(err);
      return reply.status(502).send({ error: 'Self did not accept the request; try again in a few minutes' });
    }
    if (err instanceof RelayError) {
      if (err.cause) req.log.warn(err.cause);
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
    if (err instanceof FaucetError || err instanceof ApprovalError || err instanceof ApplicationError || err instanceof DevError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof HttpError || err instanceof AuthError) {
      return reply.status(err instanceof HttpError ? err.status : err.status).send({ error: err.message });
    }
    if (err instanceof NotConfigured) return reply.status(503).send({ error: err.message });
    if (err instanceof ChainError) {
      req.log.error(err);
      return reply.status(502).send({ error: 'Stellar refused this. Nothing was changed', code: err.code });
    }
    if (unanswered(err)) {
      req.log.error(err);
      return reply.status(503).send({ error: 'Stellar could not be reached just now; try again in a minute' });
    }
    if ((err as { statusCode?: number }).statusCode === 429) return reply.status(429).send({ error: 'too many requests in a short time; wait a minute and try again' });
    if ((err as { statusCode?: number }).statusCode === 413) return reply.status(413).send({ error: 'that is too large to send' });
    req.log.error(err);
    return reply.status(500).send({ error: 'something went wrong on our side; try again in a minute' });
  });

  // ------------------------------------------------------------ helpers

  /**
   * Waits until the archive holds a transaction that has just landed, so the
   * page that asked for it does not reload into the state before it. The
   * transaction is final either way: this gives up after a few seconds.
   */
  const recorded = async (tx: string) => {
    for (let i = 0; i < 30; i++) {
      const r = (
        await db.query(
          `select exists (select 1 from events where tx_hash = $1) as held,
                  coalesce((select updated_at > now() - interval '30 seconds' from sync_state where stream = 'contracts'), false) as live`,
          [tx],
        )
      ).rows[0];
      if (r.held || !r.live) return;
      await new Promise((done) => setTimeout(done, 400));
    }
  };

  const setSession = async (req: FastifyRequest, reply: FastifyReply, userId: string) => {
    const { token, expires } = await auth.createSession(userId, { ip: req.ip, userAgent: req.headers['user-agent'] });
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: cfg.origin.startsWith('https:'),
      sameSite: 'lax',
      path: '/',
      expires,
    });
  };

  const requireUser = async (req: FastifyRequest): Promise<string> => {
    const userId = await auth.sessionUser(req.cookies[SESSION_COOKIE]);
    if (!userId) throw new HttpError(401, 'sign in first');
    return userId;
  };

  const requireRole = async (userId: string, orgId: string, roles: string[]) => {
    const r = await db.query('select role from memberships where user_id = $1 and org_id = $2', [userId, orgId]);
    if (!r.rows[0] || !roles.includes(r.rows[0].role)) throw new HttpError(403, 'your role in this organization does not allow this');
  };

  /** A person's name is fixed once Self has approved their identity. */
  const personalNameLocked = async (userId: string) => (await kyc.status({ userId })).status === 'approved';

  /**
   * An organization's legal name is fixed once its verification is finished:
   * a business when the compliance desk approves it, an authority once it is
   * accredited, a custodian once it is seated. The operator has no such step.
   */
  const orgNameLocked = async (orgId: string, kind: string) => {
    if (kind === 'business') return (await kyc.status({ orgId })).status === 'approved';
    if (kind !== 'authority' && kind !== 'custodian') return false;
    const events = kind === 'authority' ? ['requester_accredited', 'requester_carried_over'] : ['custodian_seated', 'seat_carried_over'];
    const hit = await db.query(
      `select 1 from accounts a
       join event_accounts ea on ea.account = a.address
       join events e on e.id = ea.event_id
       where a.org_id = $1 and e.contract_id = $2 and e.name = any($3)
       limit 1`,
      [orgId, cfg.chain.contracts.registry, events],
    );
    return Boolean(hit.rowCount);
  };

  const requireOperator = async (userId: string) => {
    const r = await db.query(
      `select 1 from memberships m join organizations o on o.id = m.org_id
       where m.user_id = $1 and o.kind = 'operator' and m.role in ('owner', 'admin')`,
      [userId],
    );
    if (!r.rowCount) throw new HttpError(403, 'only Warrant Desk staff can do this');
  };

  const audit = (actor: string | null, action: string, target: string | null, detail: object = {}): Promise<unknown> =>
    db.query('insert into audit_log (actor_user_id, action, target, detail) values ($1,$2,$3,$4)', [
      actor,
      action,
      target,
      JSON.stringify(detail),
    ]);

  // ------------------------------------------------------------ health

  app.get('/health', async () => {
    const sync = (await db.query(`select ledger, updated_at from sync_state where stream = 'contracts'`)).rows[0];
    return {
      ok: true,
      network: cfg.chain.network,
      archive: sync ?? null,
      integrations: {
        email: mailer.configured,
        identityVerification: Boolean(cfg.self),
        kycSigner: Boolean(cfg.keys.kyc),
        operatorSigner: Boolean(cfg.keys.operator),
      },
    };
  });

  // ------------------------------------------------------------ auth

  app.post('/auth/email-code', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req) => {
    const body = z.object({ email }).parse(req.body);
    await auth.sendEmailCode(body.email);
    return { sent: true };
  });

  app.post('/auth/register/options', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const body = z
      .union([
        z.object({ name, email, code: z.string().regex(/^\d{6}$/) }),
        z.object({ name, invitation: z.string().min(20) }),
      ])
      .parse(req.body);
    return auth.registrationOptions(body);
  });

  app.post('/auth/register', async (req, reply) => {
    const body = z.object({ challengeId: z.string().uuid(), response: z.record(z.string(), z.unknown()) }).parse(req.body);
    const { userId } = await auth.register(body.challengeId, body.response as unknown as RegistrationResponseJSON);
    await setSession(req, reply, userId);
    // The person's account follows from the passkey; the relayer deploys it.
    const account = await accounts.provisionPersonal(userId);
    if (relayer.configured) void accounts.deploy(account).catch((err) => req.log.error({ err, account }, 'account deployment failed'));
    return { userId, account };
  });

  /** What an invitation link is for, shown before the person accepts it. */
  app.get('/invitations/:token', async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(200) }).parse(req.params);
    const r = (
      await db.query(
        `select i.email, i.role, i.expires_at, i.accepted_at, o.legal_name, o.kind, o.country,
                exists(select 1 from users u where u.email = i.email) as has_account
         from invitations i join organizations o on o.id = i.org_id where i.token_hash = $1`,
        [sha256(token)],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, 'this invitation does not exist');
    return {
      email: r.email, role: r.role, organization: { name: r.legal_name, kind: r.kind, country: r.country },
      expired: new Date(r.expires_at) < new Date(), accepted: Boolean(r.accepted_at), hasAccount: r.has_account,
    };
  });

  /** A signed-in person accepts an invitation sent to their email. */
  app.post('/invitations/:token/accept', async (req) => {
    const userId = await requireUser(req);
    const { token } = z.object({ token: z.string().min(20).max(200) }).parse(req.params);
    const user = (await db.query('select email from users where id = $1', [userId])).rows[0];
    const inv = (
      await db.query(
        `update invitations set accepted_at = now()
         where token_hash = $1 and accepted_at is null and expires_at > now() and lower(email) = lower($2)
         returning id, org_id, role`,
        [sha256(token), user.email],
      )
    ).rows[0];
    if (!inv) throw new HttpError(404, 'this invitation is invalid, expired, used, or for another email');
    await db.query('insert into memberships (user_id, org_id, role) values ($1,$2,$3) on conflict do nothing', [userId, inv.org_id, inv.role]);
    await audit(userId, 'invitation.accepted', inv.id, { orgId: inv.org_id });
    return { orgId: inv.org_id };
  });

  app.post('/auth/login/options', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const body = z
      .object({
        credentialId: z.string().regex(/^[A-Za-z0-9_-]{16,1366}$/).optional(),
        transports: z.array(z.enum(['ble', 'hybrid', 'internal', 'nfc', 'usb'])).max(5).optional(),
        email: z.string().trim().email().max(254).optional(),
      })
      .parse(req.body ?? {});
    if (body.credentialId) return auth.loginOptions({ hint: { id: body.credentialId, transports: body.transports } });
    if (body.email) return auth.loginOptions({ email: body.email });
    return auth.loginOptions();
  });

  app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ challengeId: z.string().uuid(), response: z.record(z.string(), z.unknown()) }).parse(req.body);
    // The passkey's transports go back to the person who just proved they hold
    // it, so their device can name it precisely next time.
    const { userId, name, transports } = await auth.login(body.challengeId, body.response as unknown as AuthenticationResponseJSON);
    await setSession(req, reply, userId);
    return { userId, name, transports };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await auth.endSession(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', async (req) => {
    const userId = await requireUser(req);
    const user = (await db.query('select id, email, name, created_at from users where id = $1', [userId])).rows[0];
    const orgs = (
      await db.query(
        `select o.id, o.kind, o.legal_name, o.country, o.authority_kind, o.status, m.role
         from memberships m join organizations o on o.id = m.org_id where m.user_id = $1 order by o.created_at`,
        [userId],
      )
    ).rows;
    // An officer given access to an organization's account sees it with their
    // own passkey as the signer, the rules it signs under, and the account's
    // key sealed to them; everyone else sees the creator's passkey.
    const owned = (
      await db.query(
        `select a.address, a.label, a.org_id, a.status, a.deploy_tx, a.created_at, a.deposit_g,
                coalesce(s.credential_id, a.credential_id) as credential_id,
                case when s.credential_id is null then encode(a.key_data, 'base64') end as key_data,
                s.rules, s.member, s.valid_until, s.sealed_key, encode(sp.public_key, 'base64') as signer_public_key,
                a.credential_id as creator_credential_id
         from accounts a
         left join account_signers s on s.account = a.address and s.user_id = $1
         left join passkeys sp on sp.credential_id = s.credential_id
         where a.user_id = $1 or a.org_id in (select org_id from memberships where user_id = $1)
         order by a.created_at`,
        [userId],
      )
    ).rows.map(({ signer_public_key, ...a }) =>
      signer_public_key ? { ...a, key_data: keyDataOf(Buffer.from(signer_public_key, 'base64'), a.credential_id).toString('base64') } : a,
    );
    const passkeys = (
      await db.query(
        'select credential_id, label, device_type, backed_up, created_at, last_used_at, sealing_key is not null as can_receive from passkeys where user_id = $1',
        [userId],
      )
    ).rows;
    return {
      user,
      organizations: orgs,
      accounts: owned,
      passkeys,
      verification: await kyc.status({ userId }),
      chain: { network: cfg.chain.network, verifier: cfg.chain.contracts.webauthnVerifier, factory: cfg.chain.contracts.accountFactory },
    };
  });

  // ------------------------------------------------------------ identity verification

  /** Opens a Self session; the browser goes to the returned URL and comes back to /verify. */
  app.post('/kyc/start', async (req) => {
    const userId = await requireUser(req);
    return kyc.start(userId);
  });

  app.get('/kyc/status', async (req) => {
    const userId = await requireUser(req);
    const q = z.object({ orgId: z.string().uuid().optional() }).parse(req.query);
    if (q.orgId) {
      await requireRole(userId, q.orgId, ['owner', 'admin', 'member', 'officer']);
      return kyc.status({ orgId: q.orgId });
    }
    return kyc.status({ userId });
  });

  /** Brings the caller's status up to date from their Self session, without waiting for the webhook. */
  app.post('/kyc/refresh', async (req) => {
    const userId = await requireUser(req);
    await kyc.refresh(userId);
    return kyc.status({ userId });
  });

  /** On a server without Self: a person asks the compliance desk to verify them. */
  app.post('/kyc/desk', async (req) => {
    const userId = await requireUser(req);
    const { country } = z.object({ country: z.string().regex(/^[A-Z]{2}$/) }).parse(req.body);
    await kyc.requestDesk(userId, country);
    await audit(userId, 'identity.requested', userId, { country });
    return kyc.status({ userId });
  });

  /** A business's owner or admin submits its registration for the compliance desk. */
  app.post('/orgs/:id/kyb', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    const body = z
      .object({
        registrationNumber: z.string().trim().min(2).max(64),
        registry: z.string().trim().min(2).max(200),
        address: z.string().trim().min(5).max(400),
        website: z.string().trim().url().max(200).optional(),
      })
      .parse(req.body);
    await kyc.submitBusiness(id, userId, body);
    await audit(userId, 'business.submitted', id, { registrationNumber: body.registrationNumber, registry: body.registry });
    return kyc.status({ orgId: id });
  });

  app.post('/webhooks/self', async (req, reply) => {
    if (!kyc.self) throw new NotConfigured('identity verification (Self)');
    const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    let event;
    try {
      event = kyc.self.verifyWebhook(raw, req.headers as Record<string, string | string[] | undefined>);
    } catch (e) {
      if (e instanceof WebhookSignatureError) return reply.status(400).send({ error: e.message });
      throw e;
    }
    if (event) {
      await kyc.handleWebhook(event);
      await notifier.identityResult(event.external_uuid);
    }
    return { ok: true };
  });

  // ------------------------------------------------------------ accounts and relaying

  /** An organization's own account, controlled by the requesting officer's passkey. */
  app.post('/orgs/:id/account', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    const address = await accounts.provisionOrg(id, userId);
    await audit(userId, 'account.provisioned', address, { org: id });
    if (relayer.configured) await accounts.deploy(address);
    return { address };
  });

  // ------------------------------------------------------------ officers' access to an organization's account

  /** Publishes the sealing key of one of the person's passkeys, derived in the browser from its PRF secret. */
  app.put('/me/passkeys/:credentialId/sealing-key', async (req) => {
    const userId = await requireUser(req);
    const { credentialId } = z.object({ credentialId: z.string().regex(/^[A-Za-z0-9_-]{16,1366}$/) }).parse(req.params);
    const { publicKey } = z.object({ publicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }).parse(req.body);
    const pk = (await db.query('select sealing_key from passkeys where credential_id = $1 and user_id = $2', [credentialId, userId])).rows[0];
    if (!pk) throw new HttpError(404, 'no such passkey');
    // The key follows from the passkey, so it never changes; a different one means a different secret.
    if (pk.sealing_key && pk.sealing_key !== publicKey) throw new HttpError(409, 'this passkey already has a different sealing key');
    await db.query('update passkeys set sealing_key = $2 where credential_id = $1', [credentialId, publicKey]);
    if (!pk.sealing_key) {
      // A custodian ready only now may have missed orders sent before: ask for each on their behalf.
      for (const r of await documents.askForMissedOrders(userId)) {
        await audit(userId, 'order.requested', r.authorityOrgId, { warrant: r.warrant.id, custodianOrgId: r.custodianOrgId, told: r.told.length, automatic: true });
        await notifier.orderRequested({ ...r, automatic: true });
      }
    }
    return { ok: true };
  });

  app.get('/orgs/:id/access', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin', 'officer', 'member']);
    return accessOf(db, cfg, id);
  });

  const sealedBox = z.object({ epk: z.string().max(64), nonce: z.string().max(32), ciphertext: z.string().max(128) });

  const accessBody = z
    .object({
      userId: z.string().uuid(),
      credentialId: z.string().regex(/^[A-Za-z0-9_-]{16,1366}$/),
      // Either rules holding the officer's passkey, or their own account on the team.
      rules: z.record(z.string().regex(/^C[A-Z2-7]{55}$/), z.number().int().min(1)).optional(),
      member: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
      validUntil: z.number().int().min(1).max(0xfffffffe).nullable().optional(),
      sealedKey: sealedBox.optional(),
    })
    .refine((b) => Boolean(b.member) || Boolean(b.rules), 'give rules, a member, or both');
  type AccessBody = z.infer<typeof accessBody>;

  /** Records access the account's creator has just given on-chain; the rules are checked there first. */
  app.post('/orgs/:id/access', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    await grantAccess(userId, id, accessBody.parse(req.body));
    return { ok: true };
  });

  /**
   * Checks access given on-chain and records it. A team member's narrow rules
   * may be left out: they are then found on the account, as after a change
   * that waited for approval.
   */
  async function grantAccess(userId: string, id: string, body: AccessBody, dryRun = false) {
    const a = await accessOf(db, cfg, id);
    if (!a.account || a.account.status !== 'deployed') throw new HttpError(409, 'the organization has not created its account yet');
    if (a.account.creatorId !== userId) throw new HttpError(403, 'only the officer who created the account can give access to it');
    const member = a.members.find((m) => m.userId === body.userId);
    if (!member || !['owner', 'admin', 'officer'].includes(member.role)) throw new HttpError(400, 'access can be given to owners, admins and officers of the organization');
    if (member.creator) throw new HttpError(400, 'the creator already controls the account');
    const passkey = member.passkeys.find((p) => p.credentialId === body.credentialId);
    if (!passkey?.keyData) throw new HttpError(400, 'that passkey cannot sign for an account');
    if (a.kind === 'business' && !body.sealedKey) throw new HttpError(400, 'a business account needs its key sealed to the officer');
    if (body.member) {
      // Their own account approves for them, with the passkey that opens it; the key is sealed to that passkey.
      if (!member.personal || member.personal.address !== body.member) throw new HttpError(400, "a team member is the officer's own account");
      if (member.personal.credentialId !== body.credentialId) throw new HttpError(400, "use the passkey that opens the officer's own account");
      if (dryRun) return;
      if (!body.rules) {
        const held = await rulesHolding(cfg, a.account.address, Buffer.from(passkey.keyData, 'base64'));
        body.rules = Object.fromEntries(held.filter((r) => a.memberScope.includes(r.contract)).map((r) => [r.contract, r.id]));
      }
      const wrong = await checkMember(cfg, a.account.address, body.member, body.validUntil ?? null);
      if (wrong) throw new HttpError(400, `the account's team does not match: ${wrong}`);
      // And the narrow rules a member holds with their passkey, ending with their access.
      const want = [...a.memberScope].sort();
      if (JSON.stringify(Object.keys(body.rules ?? {}).sort()) !== JSON.stringify(want)) throw new HttpError(400, `rules must cover exactly ${want.join(', ') || 'nothing'}`);
      const bad = await checkRules(cfg, a.account.address, body.rules ?? {}, Buffer.from(passkey.keyData, 'base64'), body.validUntil ?? null);
      if (bad) throw new HttpError(400, `the account's rules do not match: ${bad}`);
    } else {
      if (dryRun) throw new HttpError(400, 'only a team member can be given access through an approval');
      const scope = [...a.scope].sort();
      if (JSON.stringify(Object.keys(body.rules!).sort()) !== JSON.stringify(scope)) throw new HttpError(400, `rules must cover exactly ${scope.join(', ')}`);
      const wrong = await checkRules(cfg, a.account.address, body.rules!, Buffer.from(passkey.keyData, 'base64'));
      if (wrong) throw new HttpError(400, `the account's rules do not match: ${wrong}`);
    }
    await db.query(
      `insert into account_signers (account, user_id, credential_id, rules, member, valid_until, sealed_key, granted_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (account, user_id) do update set credential_id = excluded.credential_id, rules = excluded.rules, member = excluded.member,
         valid_until = excluded.valid_until, sealed_key = excluded.sealed_key, granted_by = excluded.granted_by, granted_at = now()`,
      [
        a.account.address, body.userId, body.credentialId, JSON.stringify(body.rules ?? {}), body.member ?? null, body.member ? (body.validUntil ?? null) : null,
        body.sealedKey ? JSON.stringify(body.sealedKey) : null, userId,
      ],
    );
    await audit(userId, 'account.access_granted', a.account.address, {
      org: id, officer: body.userId, ...(body.member ? { member: body.member, validUntil: body.validUntil ?? null } : { rules: body.rules }),
    });
  }

  /** Rules on the account holding a member's passkey, including any the API has no record of. */
  app.get('/orgs/:id/access/:userId/rules', async (req) => {
    const userId = await requireUser(req);
    const p = z.object({ id: z.string().uuid(), userId: z.string().uuid() }).parse(req.params);
    await requireRole(userId, p.id, ['owner', 'admin']);
    const a = await accessOf(db, cfg, p.id);
    const member = a.members.find((m) => m.userId === p.userId);
    if (!a.account || a.account.status !== 'deployed' || !member) throw new HttpError(404, 'no such member or account');
    const rules: { id: number; contract: string; credentialId: string }[] = [];
    for (const pk of member.passkeys) {
      if (!pk.keyData) continue;
      for (const r of await rulesHolding(cfg, a.account.address, Buffer.from(pk.keyData, 'base64'))) rules.push({ ...r, credentialId: pk.credentialId });
    }
    return { rules };
  });

  /** Stops recording access once the creator has removed the officer's rules on-chain. */
  app.delete('/orgs/:id/access/:userId', async (req) => {
    const userId = await requireUser(req);
    const p = z.object({ id: z.string().uuid(), userId: z.string().uuid() }).parse(req.params);
    await requireRole(userId, p.id, ['owner', 'admin']);
    await endAccess(userId, p.id, p.userId);
    return { ok: true };
  });

  async function endAccess(userId: string, orgId: string, officer: string) {
    const p = { id: orgId, userId: officer };
    const a = await accessOf(db, cfg, p.id);
    const grant = a.members.find((m) => m.userId === p.userId)?.access;
    if (!a.account || !grant) throw new HttpError(404, 'that person has no access to the account');
    // Off the team, and every rule holding any of their passkeys gone, recorded or not.
    if (grant.member && (await stillMember(cfg, a.account.address, grant.member))) throw new HttpError(409, 'take them off the account\'s team first');
    const member = a.members.find((m) => m.userId === p.userId)!;
    for (const pk of member.passkeys) {
      if (pk.keyData && (await rulesHolding(cfg, a.account.address, Buffer.from(pk.keyData, 'base64'))).length) {
        throw new HttpError(409, "remove the officer's rules from the account first");
      }
    }
    await db.query('delete from account_signers where account = $1 and user_id = $2', [a.account.address, p.userId]);
    await audit(userId, 'account.access_removed', a.account.address, { org: p.id, officer: p.userId });
  }

  const scval = z.string().max(64_000).regex(/^[A-Za-z0-9+/=]+$/);
  const call = z.object({
    contract: z.string().regex(/^C[A-Z2-7]{55}$/),
    fn: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/),
    args: z.array(scval).max(16),
    // A payment a bank anchor is waiting for: its transaction, and the account's token with that anchor.
    anchor: z.object({ id: z.string().min(1).max(128), token: z.string().min(1).max(8192) }).optional(),
  });

  /** Simulates a call and returns the authorization entries to sign with a passkey. */
  app.post('/relay/prepare', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const c = call.parse(req.body);
    const held = await approvals.held(c);
    if (held) throw new HttpError(409, held);
    const prep = await relayer.prepare(c, userId);
    // More than one person must sign: the signatures have to last until the others approve.
    const need = await approvals.needOf(prep.auth);
    return need ? { ...prep, validUntilLedger: prep.latestLedger + APPROVAL_LEDGERS, approval: need } : prep;
  });

  /** Submits a call with its signed authorization entries; the relayer pays the fee. */
  app.post('/relay/submit', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const body = call.extend({ auth: z.array(scval).max(8) }).parse(req.body);
    const { auth: signed, ...c } = body;
    const held = await approvals.held(c);
    if (held) throw new HttpError(409, held);
    const r = await relayer.submit(c, signed, userId);
    approvals.forget(c.contract);
    // Payments are read from the chain itself; everything else from the archive.
    if (c.contract === cfg.chain.contracts.registry) await recorded(r.hash);
    return r;
  });

  // ------------------------------------------------------------ approvals

  const anchorRef = z.object({ id: z.string().min(1).max(128), token: z.string().min(1).max(8192) });
  const item = call.extend({ auth: z.array(scval).min(1).max(8) });

  /** An organization's requests waiting for approval, and the last month's closed ones. */
  app.get('/orgs/:id/approvals', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return approvals.list(userId, id);
  });

  /** Asks the account's team to approve calls the first officer has signed. */
  app.post('/approvals', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const body = z
      .object({
        account: z.string().regex(/^C[A-Z2-7]{55}$/),
        kind: z.enum(['pay', 'withdraw', 'bank', 'payroll', 'team']),
        title: z.string().trim().min(1).max(200),
        items: z.array(item).min(1).max(50),
        after: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('access'), body: accessBody }),
            z.object({ kind: z.literal('unaccess'), userId: z.string().uuid() }),
          ])
          .optional(),
      })
      .parse(req.body);
    if (body.after) {
      // Checked now, so a change that cannot be recorded never waits for anyone.
      const org = (await db.query('select org_id from accounts where address = $1', [body.account])).rows[0]?.org_id as string | undefined;
      if (!org) throw new HttpError(404, 'no such account');
      await requireRole(userId, org, ['owner', 'admin']);
      const a = await accessOf(db, cfg, org);
      if (a.account?.creatorId !== userId) throw new HttpError(403, 'only the officer who created the account can change who has access');
      if (body.after.kind === 'access') await grantAccess(userId, org, body.after.body, true);
      else if (!a.members.find((m) => m.userId === (body.after as { userId: string }).userId)?.access) throw new HttpError(404, 'that person has no access to the account');
    }
    const row = await approvals.create(userId, body);
    await audit(userId, 'approval.requested', body.account, { approval: row.id, kind: body.kind, calls: body.items.length });
    return { id: row.id, status: row.status };
  });

  /** Adds this officer's signatures; the calls are sent once enough people have approved. */
  app.post('/approvals/:id/approve', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = z.object({ items: z.array(z.object({ auth: z.array(scval).min(1).max(8), anchor: anchorRef.optional() })).min(1).max(50) }).parse(req.body);
    const row = await approvals.approve(userId, id, body.items);
    await audit(userId, 'approval.approved', row.account, { approval: id, status: row.status });
    return { id: row.id, status: row.status };
  });

  app.post('/approvals/:id/cancel', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await approvals.cancel(userId, id);
    await audit(userId, 'approval.cancelled', null, { approval: id });
    return { ok: true };
  });

  // ------------------------------------------------------------ documents, encrypted in the browser

  const documentKind = z.enum(DOCUMENT_KINDS);
  const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
  const documentId = z.object({ id: z.string().uuid() });
  const fileKeys = z.array(z.object({ credentialId: z.string().regex(/^[A-Za-z0-9_-]{16,1366}$/), sealed: sealedBox })).min(1).max(500);

  /** Whose passkeys a new document has to be shared with. */
  app.get('/documents/recipients', async (req) => {
    const userId = await requireUser(req);
    const q = z.object({ kind: documentKind, orgId: z.string().uuid() }).parse(req.query);
    return documents.recipients(userId, q.kind, q.orgId);
  });

  /** What this person's browser can share on, without asking them, with readers who became ready later. */
  app.get('/documents/to-share', async (req) => documents.toShare(await requireUser(req)));

  app.get('/documents', async (req) => {
    const userId = await requireUser(req);
    const q = z
      .object({ kind: documentKind, orgId: z.string().uuid().optional(), account: z.string().regex(/^[GC][A-Z2-7]{55}$/).optional(), fingerprint: fingerprint.optional() })
      .refine((v) => Boolean(v.orgId) !== Boolean(v.account))
      .parse(req.query);
    return documents.list(userId, q);
  });

  // Base64 makes the encrypted file a third larger on its way here.
  app.post('/documents', { bodyLimit: Math.ceil(MAX_FILE * 1.4) + 1_000_000, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const b = z
      .object({ kind: documentKind, orgId: z.string().uuid(), fingerprint, size: z.number().int().min(1), info: z.string().max(2000), content: z.string().min(1), keys: fileKeys })
      .parse(req.body);
    const r = await documents.add(userId, { ...b, info: Buffer.from(b.info, 'base64'), content: Buffer.from(b.content, 'base64') });
    await audit(userId, 'document.added', r.id, { kind: b.kind, orgId: b.orgId, fingerprint: b.fingerprint, size: b.size });
    if (b.kind === 'order') {
      await notifier.orderAdded(r.warrants);
      await notifier.orderShared(await documents.answerRequests(b.orgId, b.fingerprint));
    }
    return { id: r.id };
  });

  app.get('/documents/:id/content', async (req, reply) => {
    const userId = await requireUser(req);
    const { id } = documentId.parse(req.params);
    const { content, document, first } = await documents.content(userId, id);
    if (first) await audit(userId, 'document.opened', id, { kind: document.kind, orgId: document.org_id, fingerprint: document.fingerprint });
    return reply.type('application/octet-stream').header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').send(content);
  });

  app.post('/documents/:id/keys', async (req) => {
    const userId = await requireUser(req);
    const { id } = documentId.parse(req.params);
    const r = await documents.share(userId, id, z.object({ keys: fileKeys }).parse(req.body).keys);
    if (r.shared) await audit(userId, 'document.shared', id, { shared: r.shared });
    if (r.shared && r.kind === 'order') await notifier.orderShared(await documents.answerRequests(r.orgId, r.fingerprint));
    return { shared: r.shared };
  });

  /** A custodian asks the authority behind a pending warrant to share its signed order. */
  app.post('/warrants/:id/order-request', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const r = await documents.requestOrder(userId, id);
    if (r.told.length) {
      await audit(userId, 'order.requested', r.authorityOrgId, { warrant: id, custodianOrgId: r.custodianOrgId, told: r.told.length });
      await notifier.orderRequested(r);
    }
    return { requestedAt: r.requestedAt, authority: r.authority, told: r.told.length, again: !r.told.length };
  });

  app.get('/warrants/:id/order-requests', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    return documents.orderRequests(userId, id);
  });

  // ------------------------------------------------------------ requests to block an account

  const warrantParam = z.object({ id: z.coerce.number().int().positive() });
  const requestParam = z.object({ id: z.string().uuid() });

  /** Someone acting for the authority asks Warrant Desk to block the account its warrant names. */
  app.post('/warrants/:id/block-request', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const { id } = warrantParam.parse(req.params);
    const body = z.object({ reason: z.string().trim().min(3).max(160), note: z.string().trim().max(2000).optional() }).parse(req.body);
    const r = await blocks.ask(userId, id, body.reason, body.note);
    await audit(userId, 'block.requested', r.account, { requestId: r.id, warrant: id, authorityOrgId: r.authorityOrgId, reason: r.reason });
    await notifier.blockRequested(r);
    return { id: r.id };
  });

  app.get('/warrants/:id/block-requests', async (req) => {
    const userId = await requireUser(req);
    const { id } = warrantParam.parse(req.params);
    return { requests: await blocks.forWarrant(userId, id) };
  });

  app.post('/block-requests/:id/withdraw', async (req) => {
    const userId = await requireUser(req);
    const { id } = requestParam.parse(req.params);
    await blocks.withdraw(userId, id);
    await audit(userId, 'block.withdrawn', id);
    return { withdrawn: true };
  });

  app.get('/operator/block-requests', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    return { requests: await blocks.all() };
  });

  /** The operator blocks the account an authority asked about, or declines with an answer the authority sees. */
  app.post('/operator/block-requests/:id', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const { id } = requestParam.parse(req.params);
    const body = z
      .discriminatedUnion('decision', [
        z.object({ decision: z.literal('block'), reason: z.string().trim().min(3).max(200) }),
        z.object({ decision: z.literal('decline'), answer: z.string().trim().min(3).max(1000) }),
      ])
      .parse(req.body);
    const request = await blocks.get(id);
    if (request.decidedAt) throw new HttpError(409, 'this request has already been decided or withdrawn');
    if (body.decision === 'decline') {
      const d = await blocks.decide(id, userId, { outcome: 'declined', answer: body.answer });
      await audit(userId, 'block.declined', request.account, { requestId: id, warrant: request.warrantId, answer: body.answer });
      await notifier.blockDecided(await blocks.authorityPeople(d), d);
      return { outcome: 'declined' as const };
    }
    const listed = (await view.denyList()).find((x) => x.account === request.account);
    let tx = listed?.tx;
    if (!listed) {
      tx = (await opChain.deny(request.account, body.reason)).tx;
      await recorded(tx);
      await audit(userId, 'account.denied', request.account, { reason: body.reason, tx, requestId: id });
    }
    // Every open request about this account is answered by the one block.
    for (const d of await blocks.settle(request.account, userId, tx!)) await notifier.blockDecided(await blocks.authorityPeople(d), d);
    return { outcome: 'blocked' as const, tx: tx!, already: Boolean(listed) };
  });

  app.delete('/documents/:id', async (req) => {
    const userId = await requireUser(req);
    const { id } = documentId.parse(req.params);
    const d = await documents.remove(userId, id);
    await audit(userId, 'document.removed', id, { kind: d.kind, orgId: d.org_id, fingerprint: d.fingerprint });
    return { ok: true };
  });

  /** The text behind the `dossier_hash` of an authority's proposal. */
  app.get('/dossiers/:hash', async (req) => {
    const userId = await requireUser(req);
    return documents.dossier(userId, z.object({ hash: fingerprint }).parse(req.params).hash);
  });

  // ------------------------------------------------------------ testnet USDC faucet

  const faucetAccount = z.object({ address: z.string().regex(/^C[A-Z2-7]{55}$/) });

  /** Whether this account can take test USDC today. */
  app.get('/accounts/:address/faucet', async (req) => {
    const userId = await requireUser(req);
    const { address } = faucetAccount.parse(req.params);
    return faucet.status(userId, address);
  });

  /** Sends 10 test USDC to the caller's deployed account. Once a day. */
  app.post('/accounts/:address/faucet', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    const { address } = faucetAccount.parse(req.params);
    const result = await faucet.drip(userId, address);
    await audit(userId, 'faucet.drip', address, { amount: result.amount, hash: result.hash });
    return result;
  });

  // ------------------------------------------------------------ public archive and log

  const page = z.object({ after: z.string().optional(), limit: z.coerce.number().min(1).max(500).default(200) });

  /** Raw archived events of one account, in ledger order: wallet recovery reads this. */
  app.get('/archive/accounts/:address/events', async (req) => {
    const { address } = z.object({ address: z.string().regex(/^[GC][A-Z2-7]{55}$/) }).parse(req.params);
    const q = page.parse(req.query);
    const r = await db.query(
      `select e.id, e.contract_id, e.ledger, e.closed_at, e.tx_hash, e.name, e.topics_xdr, e.value_xdr, e.payload_xdr
       from event_accounts a join events e on e.id = a.event_id
       where a.account = $1 and e.id > coalesce($2, '') order by e.id limit $3`,
      [address, q.after ?? null, q.limit],
    );
    return { events: r.rows };
  });

  /** Raw archived events of one contract, in ledger order: nodes and auditors replay this. */
  app.get('/archive/contracts/:contractId/events', async (req) => {
    const { contractId } = z.object({ contractId: z.string().regex(/^C[A-Z2-7]{55}$/) }).parse(req.params);
    const q = page.parse(req.query);
    const r = await db.query(
      `select id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, payload_xdr
       from events where contract_id = $1 and id > coalesce($2, '') order by id limit $3`,
      [contractId, q.after ?? null, q.limit],
    );
    return { events: r.rows };
  });

  /** The public transparency log: council, rules, authorities, warrants, refusals, deny list. */
  app.get('/public/log', async (req) => {
    const q = z.object({ before: z.string().optional(), limit: z.coerce.number().min(1).max(200).default(50) }).parse(req.query);
    return { entries: await view.log(q.before, q.limit) };
  });

  app.get('/public/warrants', async () => ({ warrants: await view.warrants() }));
  app.get('/public/requesters', async () => ({ requesters: await view.requesters() }));
  app.get('/public/proposals', async () => ({ proposals: await view.proposals() }));
  app.get('/public/refusals', async () => ({ refusals: await view.refusals() }));
  app.get('/public/deny-list', async () => ({ accounts: await view.denyList() }));
  app.get('/public/key-shares', async () => ({ shares: await view.keyShares() }));
  app.get('/public/rules', async () => view.rules());

  app.get('/public/warrants/:id', async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    try {
      return { warrant: jsonSafe(await read(cfg.chain, cfg.chain.contracts.registry, 'warrant', { id })) };
    } catch (e) {
      if (e instanceof ChainError && e.code === 320) throw new HttpError(404, 'no such warrant');
      throw e;
    }
  });

  app.get('/public/council', async () => {
    const reg = cfg.chain.contracts.registry;
    const [phase, epoch, groupKey, delays, ...seats] = await Promise.all([
      read<number>(cfg.chain, reg, 'phase'),
      read<number>(cfg.chain, reg, 'epoch'),
      read<Buffer | undefined>(cfg.chain, reg, 'group_key'),
      read<{ scope_change: bigint | number; accreditation: bigint | number; custodian_change: bigint | number }>(cfg.chain, reg, 'delays'),
      ...[1, 2, 3].map((seat) => read(cfg.chain, reg, 'custodian', { seat })),
    ]);
    const seconds = (v: bigint | number) => Number(v);
    return {
      phase: ['forming', 'active', 'resharing'][phase],
      epoch,
      auditorKey: groupKey ? Buffer.from(groupKey).toString('hex') : null,
      delays: {
        scopeChange: seconds(delays.scope_change),
        accreditation: seconds(delays.accreditation),
        custodianChange: seconds(delays.custodian_change),
      },
      seats: await Promise.all(
        seats.map(async (c, i) => {
          const node = (c as { node?: string } | undefined)?.node;
          const org = node
            ? (await db.query('select id, node_url, country from organizations where node_address = $1', [node])).rows[0]
            : undefined;
          return { seat: i + 1, custodian: c ? jsonSafe(c) : null, nodeUrl: org?.node_url ?? null, orgId: org?.id ?? null };
        }),
      ),
    };
  });

  // ------------------------------------------------------------ developer platform

  developerRoutes(app, {
    db, cfg, relayer, faucet, apps: devApps, accounts: devAccounts, events: devEvents,
    requireUser, requireOperator, audit,
  });

  // ------------------------------------------------------------ notices

  app.get('/me/notifications', async (req) => {
    const userId = await requireUser(req);
    const r = await db.query(
      'select id, kind, title, body, event_id, created_at, read_at from notifications where user_id = $1 order by created_at desc limit 100',
      [userId],
    );
    return { notifications: r.rows };
  });

  /** The signed-in person can correct their name until identity verification is approved. */
  app.put('/me/name', async (req) => {
    const userId = await requireUser(req);
    const { name: next } = z.object({ name }).parse(req.body);
    if (await personalNameLocked(userId)) throw new HttpError(409, 'your name is fixed once your identity is verified');
    const prev = (await db.query('select name from users where id = $1', [userId])).rows[0].name as string;
    if (prev !== next) {
      await db.query('update users set name = $2 where id = $1', [userId, next]);
      await audit(userId, 'profile.name', userId, { from: prev, to: next });
    }
    return { name: next };
  });

  app.post('/me/notifications/:id/read', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await db.query('update notifications set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2', [id, userId]);
    return { ok: true };
  });

  // ------------------------------------------------------------ joining: businesses and applications

  const applications = new Applications(db, kyc, notifier, audit);
  const applicationParam = z.object({ id: z.string().uuid() });
  const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
  const applicationBody = z.object({
    kind: z.enum(['authority', 'custodian']),
    legalName: name,
    country,
    authorityKind: z.enum(['tax_authority', 'financial_regulator', 'court', 'law_enforcement']).optional(),
    registrationNumber: optional(64),
    website: optional(200).refine((v) => !v || /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(v), 'a web address starting with https://'),
    independent: z.boolean().optional(),
    independenceNote: optional(2000),
    position: z.string().trim().min(2).max(120),
    workEmail: z.union([email, z.literal('')]).optional().transform((v) => v || undefined),
  });

  /** Anyone signed in sets up a business and owns it. Its details are checked later, before payroll. */
  app.post('/orgs', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    const body = z.object({ legalName: name, country }).parse(req.body);
    return applications.createBusiness(userId, body);
  });

  app.get('/me/applications', async (req) => applications.mine(await requireUser(req)));

  app.post('/applications', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    return applications.create(userId, applicationBody.parse(req.body));
  });

  app.get('/applications/:id', async (req) => {
    const userId = await requireUser(req);
    return applications.get(userId, applicationParam.parse(req.params).id);
  });

  app.put('/applications/:id', async (req) => {
    const userId = await requireUser(req);
    await applications.update(userId, applicationParam.parse(req.params).id, applicationBody.parse(req.body));
    return { ok: true };
  });

  app.post('/applications/:id/send', async (req) => {
    const userId = await requireUser(req);
    await applications.send(userId, applicationParam.parse(req.params).id);
    return { ok: true };
  });

  app.post('/applications/:id/withdraw', async (req) => {
    const userId = await requireUser(req);
    await applications.withdraw(userId, applicationParam.parse(req.params).id);
    return { ok: true };
  });

  app.get('/operator/applications', async (req) => {
    await requireOperator(await requireUser(req));
    return applications.list();
  });

  app.get('/operator/applications/:id', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    return applications.review(userId, applicationParam.parse(req.params).id);
  });

  app.post('/operator/applications/:id/decision', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z.object({ outcome: z.enum(['approve', 'correct', 'decline']), message: z.string().trim().max(2000).optional() }).parse(req.body);
    return applications.decide(userId, applicationParam.parse(req.params).id, body.outcome, body.message);
  });

  // ------------------------------------------------------------ operator console

  app.post('/operator/organizations', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z
      .object({
        kind: z.enum(['business', 'authority', 'custodian']),
        legalName: name,
        country,
        authorityKind: z.enum(['tax_authority', 'financial_regulator', 'court', 'law_enforcement']).optional(),
      })
      .refine((b) => (b.kind === 'authority') === Boolean(b.authorityKind), 'authorityKind is required for authorities only')
      .parse(req.body);
    const r = await db.query(
      'insert into organizations (kind, legal_name, country, authority_kind) values ($1,$2,$3,$4) returning id',
      [body.kind, body.legalName, body.country, body.authorityKind ?? null],
    );
    await audit(userId, 'organization.created', r.rows[0].id, body);
    return { id: r.rows[0].id };
  });

  const invite = async (userId: string, orgId: string, to: string, role: string) => {
    const token = newToken();
    const r = await db.query(
      `insert into invitations (email, org_id, role, token_hash, invited_by, expires_at)
       values ($1,$2,$3,$4,$5, now() + interval '14 days') returning id`,
      [to, orgId, role, sha256(token), userId],
    );
    const org = (await db.query('select legal_name from organizations where id = $1', [orgId])).rows[0];
    const link = `${cfg.origin}/join/${token}`;
    // The link only works for the invited email, so the inviter may also
    // deliver it themselves; when email is not set up that is the only way.
    let emailed = false;
    let emailError: string | undefined;
    if (mailer.configured) {
      try {
        await mailer.send({
          to,
          subject: `You are invited to Warrant Desk for ${org.legal_name}`,
          text: `You have been invited to join ${org.legal_name} on Warrant Desk.\n\nAccept within 14 days: ${link}\n\nYou will create a passkey; no password is involved.`,
        });
        emailed = true;
      } catch (e) {
        emailError = (e as Error).message;
      }
    }
    await audit(userId, 'invitation.created', r.rows[0].id, { email: to, orgId, role, emailed });
    return { id: r.rows[0].id as string, link, emailed, ...(emailError ? { emailError } : {}) };
  };

  app.post('/operator/invitations', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z
      .object({ email, orgId: z.string().uuid(), role: z.enum(['owner', 'admin', 'officer', 'member']) })
      .parse(req.body);
    const target = (await db.query('select status from organizations where id = $1', [body.orgId])).rows[0];
    if (!target) throw new HttpError(404, 'no such organization');
    if (target.status === 'applied') throw new HttpError(409, 'this organization is still an application. Decide it under Applications');
    return invite(userId, body.orgId, body.email, body.role);
  });

  app.get('/operator/organizations', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const r = await db.query(
      `select o.*, (select count(*) from memberships m where m.org_id = o.id)::int as members,
              (select status from verifications v where v.org_id = o.id) as verification,
              (select a.address from accounts a where a.org_id = o.id and a.status = 'deployed' limit 1) as account
       from organizations o where o.status <> 'applied' order by o.created_at desc`,
    );
    const nodes = cfg.chain.nodes ?? [];
    return {
      organizations: r.rows.map((row) => ({
        ...row,
        node_seat: row.node_address ? nodes.findIndex((n) => n.address === row.node_address) + 1 || null : null,
      })),
    };
  });

  app.get('/operator/audit', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const r = await db.query(
      `select a.*, u.email as actor_email from audit_log a left join users u on u.id = a.actor_user_id order by a.id desc limit 200`,
    );
    return { entries: r.rows };
  });

  // ------------------------------------------------------------ warrants about me

  /** Every warrant naming one of the person's (or their organizations') accounts, including unsealed ones. */
  app.get('/me/warrants', async (req) => {
    const userId = await requireUser(req);
    const mine = new Set(
      (
        await db.query(
          `select address from accounts where user_id = $1 or org_id in (select org_id from memberships where user_id = $1)`,
          [userId],
        )
      ).rows.map((r) => r.address as string),
    );
    const all = await view.warrants();
    return { warrants: all.filter((w) => mine.has(w.subject.named ?? '') || mine.has(w.revealed ?? '')) };
  });

  // ------------------------------------------------------------ organizations

  app.get('/orgs/:id', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin', 'officer', 'member']);
    const org = (await db.query('select * from organizations where id = $1', [id])).rows[0];
    const members = (
      await db.query(
        `select u.id, u.name, u.email, m.role, m.created_at from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by m.created_at`,
        [id],
      )
    ).rows;
    const invitations = (
      await db.query(
        `select id, email, role, created_at, expires_at, accepted_at from invitations where org_id = $1 order by created_at desc`,
        [id],
      )
    ).rows;
    const account = (
      await db.query(`select address, status, deploy_tx, encode(key_data, 'base64') as key_data from accounts where org_id = $1 limit 1`, [id])
    ).rows[0] ?? null;
    const nodes = cfg.chain.nodes ?? [];
    let offeredNode: { address: string; url: string; seat: number } | null = null;
    if (org.kind === 'custodian' && !org.node_address) {
      const custodians = await db.query(`select id, node_address from organizations where kind = 'custodian' and status <> 'applied' order by created_at, id`);
      const waiting = custodians.rows.filter((r) => !r.node_address).map((r) => r.id as string);
      const taken = new Set(custodians.rows.map((r) => r.node_address as string | null).filter((a): a is string => Boolean(a)));
      offeredNode = offerNode(id, waiting, nodes, taken);
    }
    const nodeSeat = org.node_address ? nodes.findIndex((n) => n.address === org.node_address) + 1 || null : offeredNode?.seat ?? null;
    return { organization: org, members, invitations, account, offeredNode, nodeSeat, verification: await kyc.status({ orgId: id }), nameLocked: await orgNameLocked(id, org.kind) };
  });

  /** Owners and admins can correct the legal name until the organization's verification is finished. */
  app.put('/orgs/:id/name', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    const { legalName } = z.object({ legalName: name }).parse(req.body);
    const org = (await db.query('select kind, legal_name from organizations where id = $1', [id])).rows[0];
    if (await orgNameLocked(id, org.kind)) throw new HttpError(409, 'the legal name is fixed once this organization is verified');
    if (org.legal_name !== legalName) {
      await db.query('update organizations set legal_name = $2 where id = $1', [id, legalName]);
      await db.query('update accounts set label = $2 where org_id = $1', [id, legalName]);
      await audit(userId, 'organization.name', id, { from: org.legal_name, to: legalName });
    }
    return { legalName };
  });

  /** An organization's owners and admins invite their own colleagues. */
  app.post('/orgs/:id/invitations', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    const body = z.object({ email, role: z.enum(['admin', 'officer', 'member']) }).parse(req.body);
    return invite(userId, id, body.email, body.role);
  });

  /** A custodian activates the node prepared for it: the address and URL are already running. */
  app.put('/orgs/:id/node', async (req) => {
    const userId = await requireUser(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireRole(userId, id, ['owner', 'admin']);
    const body = z
      .object({
        address: z.string().regex(/^G[A-Z2-7]{55}$/),
        url: z.string().url().refine((u) => u.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)/.test(u), 'the node must be served over https'),
      })
      .parse(req.body);
    const org = (await db.query('select kind, node_address from organizations where id = $1', [id])).rows[0];
    if (org?.kind !== 'custodian') throw new HttpError(400, 'only custodians run nodes');
    const url = body.url.replace(/\/$/, '');
    const nodes = cfg.chain.nodes ?? [];
    const prepared = nodes.find((n) => n.address === body.address && n.url.replace(/\/$/, '') === url);
    if (!prepared) throw new HttpError(400, 'that is not one of the prepared nodes');
    if (org.node_address && org.node_address !== body.address) throw new HttpError(409, 'this organization has already switched on its node');
    if (!org.node_address) {
      const custodians = await db.query(`select id, node_address from organizations where kind = 'custodian' and status <> 'applied' order by created_at, id`);
      const waiting = custodians.rows.filter((r) => !r.node_address).map((r) => r.id as string);
      const taken = new Set(custodians.rows.map((r) => r.node_address as string | null).filter((a): a is string => Boolean(a)));
      const offered = offerNode(id, waiting, nodes, taken);
      if (offered?.address !== body.address) throw new HttpError(409, 'this node is prepared for another custodian');
    }
    const clash = await db.query('select id from organizations where node_address = $1 and id <> $2', [body.address, id]);
    if (clash.rows[0]) throw new HttpError(409, 'another custodian has already switched on that node');
    await db.query('update organizations set node_address = $2, node_url = $3 where id = $1', [id, body.address, url]);
    await audit(userId, 'custodian.node_registered', id, body);
    return { ok: true };
  });

  // ------------------------------------------------------------ operator on-chain actions

  app.post('/operator/custodians/seat', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z.object({ seat: z.number().int().min(1).max(3), orgId: z.string().uuid(), independent: z.boolean() }).parse(req.body);
    const r = await opChain.seat(body.seat, body.orgId, body.independent);
    await recorded(r.tx);
    await audit(userId, 'custodian.seated', body.orgId, { ...body, ...r });
    return r;
  });

  const rule = z.object({
    max_window_days: z.number().int().min(1).max(3660),
    max_embargo_days: z.number().int().min(0).max(3660),
    expiry_days: z.number().int().min(1).max(366),
  });
  const proposal = z.discriminatedUnion('type', [
    z.object({ type: z.literal('accredit'), orgId: z.string().uuid() }),
    z.object({
      type: z.literal('setProfile'),
      name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
      rules: z.partialRecord(z.enum(['tax_authority', 'financial_regulator', 'court', 'law_enforcement']), rule),
    }),
    z.object({ type: z.literal('assignCountry'), country, profile: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/) }),
    z.object({ type: z.literal('replaceCustodian'), seat: z.number().int().min(1).max(3), orgId: z.string().uuid(), independent: z.boolean() }),
    z.object({ type: z.literal('refreshShares') }),
  ]);

  app.post('/operator/proposals', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = proposal.parse(req.body) as ProposalInput;
    const r = await opChain.propose(body);
    await recorded(r.tx);
    await audit(userId, 'proposal.created', String(r.id), { ...body, tx: r.tx });
    return r;
  });

  app.post('/operator/proposals/:id/:op', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const p = z.object({ id: z.coerce.number().int().positive(), op: z.enum(['execute', 'cancel']) }).parse(req.params);
    const r = p.op === 'execute' ? await opChain.execute(p.id) : await opChain.cancel(p.id);
    await recorded(r.tx);
    await audit(userId, `proposal.${p.op}d`, String(p.id), r);
    return r;
  });

  app.post('/operator/requesters/suspend', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z.object({ account: z.string().regex(/^[GC][A-Z2-7]{55}$/), reason: z.string().trim().min(3).max(200) }).parse(req.body);
    const r = await opChain.suspend(body.account, body.reason);
    await recorded(r.tx);
    await audit(userId, 'requester.suspended', body.account, { ...body, ...r });
    return r;
  });

  app.post('/operator/deny-list', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const body = z
      .object({ account: z.string().regex(/^[GC][A-Z2-7]{55}$/), reason: z.string().trim().min(3).max(200), remove: z.boolean().default(false) })
      .parse(req.body);
    const r = await opChain.deny(body.account, body.reason, body.remove);
    await recorded(r.tx);
    await audit(userId, body.remove ? 'account.undenied' : 'account.denied', body.account, { reason: body.reason, ...r });
    if (!body.remove) for (const d of await blocks.settle(body.account, userId, r.tx)) await notifier.blockDecided(await blocks.authorityPeople(d), d);
    return r;
  });

  // ------------------------------------------------------------ compliance desk: business verification

  app.get('/operator/kyb', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    return { pending: await kyc.pendingBusinesses(), people: await kyc.pendingPeople(), personMethod: kyc.personMethod };
  });

  app.post('/operator/people/:userId', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const { userId: person } = z.object({ userId: z.string().uuid() }).parse(req.params);
    const body = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).parse(req.body);
    const tx = await kyc.reviewPerson(person, userId, body.approve, body.note);
    await notifier.identityResult(person);
    const who = (await db.query('select email from users where id = $1', [person])).rows[0]?.email;
    await audit(userId, body.approve ? 'identity.approved' : 'identity.returned', person, { email: who, note: body.note, tx });
    return { ok: true, tx: tx ?? null };
  });

  app.post('/operator/kyb/:orgId', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const { orgId } = z.object({ orgId: z.string().uuid() }).parse(req.params);
    const body = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).parse(req.body);
    const tx = await kyc.reviewBusiness(orgId, userId, body.approve, body.note);
    await notifier.businessDecision(orgId, body.approve, body.note);
    await audit(userId, body.approve ? 'business.approved' : 'business.returned', orgId, { note: body.note, tx });
    return { ok: true, tx: tx ?? null };
  });

  app.get('/operator/status', async (req) => {
    const userId = await requireUser(req);
    await requireOperator(userId);
    const counts = (
      await db.query(
        `select (select count(*) from users)::int as users,
                (select count(*) from accounts where status = 'deployed')::int as accounts,
                (select count(*) from accounts where status = 'pending')::int as pending_accounts,
                (select count(*) from verifications where status = 'approved')::int as verified,
                (select count(*) from verifications where status in ('pending', 'on_hold'))::int as in_review,
                (select count(*) from relayed_transactions where contract <> 'ledger' and created_at > now() - interval '1 day')::int as relayed_24h,
                (select coalesce(sum(fee_charged), 0)::bigint from relayed_transactions where contract <> 'ledger' and created_at > now() - interval '1 day') as fees_24h,
                (select coalesce(sum(fee_charged), 0)::bigint from relayed_transactions where contract = 'ledger' and status = 'success' and created_at > now() - interval '90 days') as rent_90d`,
      )
    ).rows[0];
    const sync = (await db.query('select * from sync_state')).rows;
    // The ledger entries nearest to expiring, as the upkeep last saw them.
    const ttl = (
      await db.query(
        // Days left now: from the ledger at the check, less the time since.
        `select kind, label, live_until is null as archived,
                round(((live_until - checked_ledger) * 5 - extract(epoch from now() - checked_at)) / 86400.0, 1)::float as days_left
         from ttl_watch order by live_until - checked_ledger asc nulls first limit 5`,
      )
    ).rows;
    const watchedCount = (await db.query('select count(*)::int as n, max(checked_at) as at from ttl_watch')).rows[0];
    return {
      counts,
      archive: sync,
      upkeep: { running: relayer.configured, watched: watchedCount.n as number, checkedAt: watchedCount.at as string | null, soonest: ttl },
      signers: {
        kyc: Boolean(cfg.keys.kyc), operator: Boolean(cfg.keys.operator), admin: Boolean(cfg.keys.admin),
        complianceDesk: Boolean(cfg.keys.desk), relayerChannels: cfg.keys.relayers.length,
      },
      integrations: { email: mailer.configured, identityVerification: Boolean(cfg.self), identityWebhook: Boolean(cfg.self?.webhookSecret) },
      chain: cfg.chain,
    };
  });

  return app;
}
