/**
 * Passkey sign-up and sign-in (WebAuthn), and cookie sessions.
 *
 * - Holders sign up with a one-time email code, then create a passkey.
 * - Authorities, custodians and operator staff sign up through an invitation,
 *   whose link already proves control of the email address.
 * - Sign-in is a passkey, with no username. The request names the passkeys
 *   registered here, so the browser asks for one of those instead of every
 *   passkey stored for the site.
 *
 * Passkeys are created with the PRF extension requested: the web app derives
 * the holder's confidential-token keys from it (packages/sdk/src/keys.ts).
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { Config } from './config.js';
import { type Db, inTx } from './db.js';
import type { Mailer } from './mailer.js';

export const SESSION_COOKIE = 'wd_session';
/** COSE id of ECDSA over P-256 with SHA-256. */
const ES256 = -7;
const CHALLENGE_TTL_MS = 5 * 60_000;
const CODE_TTL_MS = 10 * 60_000;
const MAX_CODE_ATTEMPTS = 5;

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest();
export const newToken = () => randomBytes(32).toString('base64url');

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export class Auth {
  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private readonly mailer: Mailer,
  ) {}

  // ------------------------------------------------------------ email codes

  async sendEmailCode(email: string): Promise<void> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.query(
      `insert into email_codes (email, code_hash, expires_at) values ($1, $2, now() + $3 * interval '1 millisecond')`,
      [email, sha256(`${email.toLowerCase()}:${code}`), CODE_TTL_MS],
    );
    const safe = email.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    await this.mailer.send({
      to: email,
      subject: 'Continue on Warrant Desk',
      text: `Use this code to continue on Warrant Desk:\n\n${code}\n\nIt expires in 10 minutes. It was requested for ${email}.\n\nIf you did not request it, you can ignore this message.`,
      html: `<!doctype html><html><body style="margin:0;padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1a1a1a;font-size:16px;line-height:1.5"><p>Use this code to continue on Warrant Desk.</p><p style="font-family:ui-monospace,monospace;font-size:24px;margin:24px 0">${code}</p><p style="color:#555">It expires in 10 minutes. It was requested for ${safe}.</p><p style="color:#555">If you did not request it, you can ignore this message.</p></body></html>`,
    });
  }

  private async consumeEmailCode(email: string, code: string): Promise<void> {
    const row = (
      await this.db.query(
        `select id, code_hash, attempts from email_codes
         where email = $1 and consumed_at is null and expires_at > now() order by expires_at desc limit 1`,
        [email],
      )
    ).rows[0];
    if (!row || row.attempts >= MAX_CODE_ATTEMPTS) throw new AuthError('code expired, request a new one');
    const ok = timingSafeEqual(row.code_hash, sha256(`${email.toLowerCase()}:${code}`));
    await this.db.query(
      `update email_codes set attempts = attempts + 1, consumed_at = case when $2 then now() end where id = $1`,
      [row.id, ok],
    );
    if (!ok) throw new AuthError('wrong code');
  }

  // ------------------------------------------------------------ registration

  /** Options for creating a passkey, after an email code or with an invitation. */
  async registrationOptions(input: { name: string } & ({ email: string; code: string } | { invitation: string })) {
    let email: string;
    let invitationId: string | null = null;
    if ('invitation' in input) {
      const inv = (
        await this.db.query(
          'select id, email from invitations where token_hash = $1 and accepted_at is null and expires_at > now()',
          [sha256(input.invitation)],
        )
      ).rows[0];
      if (!inv) throw new AuthError('invitation is invalid or has expired', 404);
      email = inv.email;
      invitationId = inv.id;
    } else {
      email = input.email;
      await this.consumeEmailCode(email, input.code);
    }
    if ((await this.db.query('select 1 from users where email = $1', [email])).rowCount) {
      throw new AuthError('an account already exists for this email; sign in instead', 409);
    }
    const userId = randomBytes(32);
    const options = await generateRegistrationOptions({
      rpName: this.cfg.rpName,
      rpID: this.cfg.rpId,
      userName: email,
      userDisplayName: input.name,
      userID: userId,
      attestationType: 'none',
      // Smart accounts check P-256 signatures only, so ask for nothing else.
      supportedAlgorithmIDs: [ES256],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
    });
    const ch = await this.db.query(
      `insert into challenges (challenge, purpose, email, name, invitation_id, expires_at)
       values ($1, 'register', $2, $3, $4, now() + $5 * interval '1 millisecond') returning id`,
      [options.challenge, email, input.name, invitationId, CHALLENGE_TTL_MS],
    );
    return { challengeId: ch.rows[0].id as string, options };
  }

  async register(challengeId: string, response: RegistrationResponseJSON): Promise<{ userId: string }> {
    const ch = await this.takeChallenge(challengeId, 'register');
    const v = await verifyRegistrationResponse({
      response,
      expectedChallenge: ch.challenge,
      expectedOrigin: this.cfg.origin,
      expectedRPID: this.cfg.rpId,
      requireUserVerification: true,
      supportedAlgorithmIDs: [ES256],
    });
    if (!v.verified) throw new AuthError('passkey could not be verified');
    const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
    return inTx(this.db, async (tx) => {
      const user = await tx.query(
        'insert into users (email, name, email_verified_at) values ($1, $2, now()) returning id',
        [ch.email, ch.name],
      );
      const userId = user.rows[0].id as string;
      await tx.query(
        `insert into passkeys (credential_id, user_id, public_key, counter, transports, device_type, backed_up)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [credential.id, userId, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? [],
          credentialDeviceType, credentialBackedUp],
      );
      if (ch.invitation_id) {
        const inv = (
          await tx.query(
            'update invitations set accepted_at = now() where id = $1 and accepted_at is null returning org_id, role',
            [ch.invitation_id],
          )
        ).rows[0];
        if (!inv) throw new AuthError('invitation was already used', 409);
        if (inv.org_id) {
          await tx.query('insert into memberships (user_id, org_id, role) values ($1,$2,$3)', [userId, inv.org_id, inv.role]);
        }
      }
      await tx.query(`insert into audit_log (actor_user_id, action, target) values ($1::uuid, 'user.registered', $1::text)`, [userId]);
      return { userId };
    });
  }

  // ------------------------------------------------------------ sign-in

  /**
   * Sign-in always names the passkey it wants, so the browser goes straight to
   * the biometric prompt instead of listing every passkey it holds for this
   * site. It learns which one from either:
   *  - `hint`: the passkey this device last signed in with, which the device
   *    remembers. It is echoed without being looked up.
   *  - `email`: typed on a device that remembers none. The person's passkeys
   *    are named; an email with no account gets a decoy passkey that is the
   *    same on every request, so the answer does not reveal who has an account.
   * With neither, the browser lists its passkeys for this site.
   */
  async loginOptions(by?: { hint: { id: string; transports?: AuthenticatorTransport[] } } | { email: string }) {
    let allow: { id: string; transports?: AuthenticatorTransport[] }[] | undefined;
    if (by && 'hint' in by) {
      allow = [{ id: by.hint.id, ...(by.hint.transports?.length ? { transports: by.hint.transports } : {}) }];
    } else if (by) {
      const rows = (
        await this.db.query(
          `select p.credential_id, p.transports from passkeys p join users u on u.id = p.user_id
           where u.email = $1 order by p.last_used_at desc nulls last, p.created_at desc`,
          [by.email.trim()],
        )
      ).rows;
      allow = rows.length
        ? rows.map((r) => ({ id: r.credential_id as string, ...(r.transports?.length ? { transports: r.transports as AuthenticatorTransport[] } : {}) }))
        : [{ id: await this.decoyCredential(by.email), transports: ['hybrid', 'internal'] }];
    }
    const options = await generateAuthenticationOptions({
      rpID: this.cfg.rpId,
      userVerification: 'required',
      ...(allow ? { allowCredentials: allow } : {}),
    });
    const ch = await this.db.query(
      `insert into challenges (challenge, purpose, expires_at)
       values ($1, 'login', now() + $2 * interval '1 millisecond') returning id`,
      [options.challenge, CHALLENGE_TTL_MS],
    );
    return { challengeId: ch.rows[0].id as string, options };
  }

  async login(challengeId: string, response: AuthenticationResponseJSON): Promise<{ userId: string; name: string; transports: AuthenticatorTransport[] }> {
    const ch = await this.takeChallenge(challengeId, 'login');
    const pk = (await this.db.query('select p.*, u.name from passkeys p join users u on u.id = p.user_id where p.credential_id = $1', [response.id])).rows[0];
    if (!pk) throw new AuthError('this passkey is not registered here', 401);
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: ch.challenge,
      expectedOrigin: this.cfg.origin,
      expectedRPID: this.cfg.rpId,
      requireUserVerification: true,
      credential: { id: pk.credential_id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports },
    });
    if (!v.verified) throw new AuthError('passkey could not be verified', 401);
    await this.db.query('update passkeys set counter = $2, last_used_at = now() where credential_id = $1', [
      pk.credential_id,
      v.authenticationInfo.newCounter,
    ]);
    return { userId: pk.user_id, name: pk.name as string, transports: (pk.transports ?? []) as AuthenticatorTransport[] };
  }

  /** A passkey id that looks real, made from the email with a key only this server holds. */
  private async decoyCredential(email: string) {
    const key = await this.serverSecret('login-decoy');
    return createHmac('sha256', key).update(email.trim().toLowerCase()).digest().subarray(0, 20).toString('base64url');
  }

  private async serverSecret(name: string): Promise<Buffer> {
    await this.db.query('insert into server_secrets (name, value) values ($1, $2) on conflict (name) do nothing', [name, randomBytes(32)]);
    return (await this.db.query('select value from server_secrets where name = $1', [name])).rows[0].value;
  }

  private async takeChallenge(id: string, purpose: string) {
    const ch = (
      await this.db.query('delete from challenges where id = $1 and purpose = $2 returning *', [id, purpose])
    ).rows[0];
    if (!ch || ch.expires_at < new Date()) throw new AuthError('sign-in request expired, try again');
    return ch;
  }

  // ------------------------------------------------------------ sessions

  async createSession(userId: string, meta: { ip?: string; userAgent?: string }): Promise<{ token: string; expires: Date }> {
    const token = newToken();
    const expires = new Date(Date.now() + this.cfg.sessionTtlDays * 86_400_000);
    await this.db.query(
      'insert into sessions (token_hash, user_id, expires_at, ip, user_agent) values ($1,$2,$3,$4,$5)',
      [sha256(token), userId, expires, meta.ip ?? null, meta.userAgent ?? null],
    );
    return { token, expires };
  }

  async sessionUser(token: string | undefined): Promise<string | undefined> {
    if (!token) return undefined;
    const r = await this.db.query('select user_id from sessions where token_hash = $1 and expires_at > now()', [sha256(token)]);
    return r.rows[0]?.user_id;
  }

  async endSession(token: string): Promise<void> {
    await this.db.query('delete from sessions where token_hash = $1', [sha256(token)]);
  }
}
