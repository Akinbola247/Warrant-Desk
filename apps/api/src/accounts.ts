/**
 * Passkey accounts for people and organizations.
 *
 * A person's account follows from their first passkey: the API knows its
 * address the moment the passkey is registered, records it as pending, and
 * the relayer deploys it through the factory. An organization's account
 * uses the founding officer's passkey under `sha256(org id)`, so it is a
 * different address with its own spending key. Once an account is live and
 * its owner's identity verification is approved, the verification is
 * written to the policy contract against it.
 */
import { createHash } from 'node:crypto';
import { decodeCredentialPublicKey } from '@simplewebauthn/server/helpers';
import { Address, xdr } from '@stellar/stellar-sdk';
import { PERSONAL_SALT, accountAddress, passkeyKeyData, read } from '@warrant-desk/chain';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { DepositIntake } from './depositIntake.js';
import type { Kyc } from './kyc.js';
import type { Relayed, Relayer } from './relayer.js';

export interface Logger {
  info(o: object, msg: string): void;
  error(o: object, msg: string): void;
}

/** 65-byte uncompressed key from a COSE EC2 P-256 key, as WebAuthn stores it. */
export function uncompressedFromCose(cose: Uint8Array): Uint8Array {
  const key = decodeCredentialPublicKey(new Uint8Array(cose)) as unknown as Map<number, unknown>;
  const [kty, alg, crv] = [key.get(1), key.get(3), key.get(-1)];
  if (kty !== 2 || alg !== -7 || crv !== 1) throw new Error('passkey is not an ES256 (P-256) key');
  const x = key.get(-2) as Uint8Array;
  const y = key.get(-3) as Uint8Array;
  return new Uint8Array([4, ...x, ...y]);
}

export const orgSalt = (orgId: string) => new Uint8Array(createHash('sha256').update(`org:${orgId}`).digest());

export class Accounts {
  /** Deployments under way in this process, so a request and the background pass share one. */
  private static readonly deploying = new Map<string, Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private readonly relayer: Relayer,
    private readonly kyc: Kyc,
    private readonly log?: Logger,
    private readonly intake?: DepositIntake,
  ) {}

  private async passkeyOf(userId: string) {
    const pk = (
      await this.db.query('select credential_id, public_key from passkeys where user_id = $1 order by created_at limit 1', [userId])
    ).rows[0];
    if (!pk) throw new Error('user has no passkey');
    const keyData = passkeyKeyData(uncompressedFromCose(new Uint8Array(pk.public_key)), Buffer.from(pk.credential_id, 'base64url'));
    return { credentialId: pk.credential_id as string, keyData };
  }

  private address(salt: Uint8Array, keyData: Uint8Array) {
    return accountAddress(this.cfg.chain.contracts.accountFactory, this.cfg.chain.networkPassphrase, salt, keyData);
  }

  /** Records a person's account; idempotent. */
  async provisionPersonal(userId: string): Promise<string> {
    const existing = (await this.db.query('select address from accounts where user_id = $1 and org_id is null limit 1', [userId])).rows[0];
    if (existing) return existing.address;
    const { credentialId, keyData } = await this.passkeyOf(userId);
    const address = this.address(PERSONAL_SALT, keyData);
    await this.db.query(
      `insert into accounts (address, user_id, label, key_data, salt, credential_id, status)
       values ($1,$2,'Personal account',$3,$4,$5,'pending') on conflict (address) do nothing`,
      [address, userId, Buffer.from(keyData), Buffer.from(PERSONAL_SALT), credentialId],
    );
    return address;
  }

  /** Records an organization's account, signed for by `userId`'s passkey; idempotent. */
  async provisionOrg(orgId: string, userId: string): Promise<string> {
    const existing = (await this.db.query('select address from accounts where org_id = $1 limit 1', [orgId])).rows[0];
    if (existing) return existing.address;
    const org = (await this.db.query('select legal_name from organizations where id = $1', [orgId])).rows[0];
    const { credentialId, keyData } = await this.passkeyOf(userId);
    const salt = orgSalt(orgId);
    const address = this.address(salt, keyData);
    await this.db.query(
      `insert into accounts (address, org_id, label, key_data, salt, credential_id, status)
       values ($1,$2,$3,$4,$5,$6,'pending') on conflict (address) do nothing`,
      [address, orgId, org?.legal_name ?? 'Organization account', Buffer.from(keyData), Buffer.from(salt), credentialId],
    );
    return address;
  }

  /** Whether the contract exists on-chain (its rules can be read). */
  private async isDeployed(address: string): Promise<boolean> {
    try {
      await read(this.cfg.chain, address, 'get_context_rules_count');
      return true;
    } catch {
      return false;
    }
  }

  /** Deploys one pending account and links its verification. */
  deploy(address: string): Promise<void> {
    let running = Accounts.deploying.get(address);
    if (!running) {
      running = this.deployOnce(address).finally(() => Accounts.deploying.delete(address));
      Accounts.deploying.set(address, running);
    }
    return running;
  }

  /** Creates the contract; null when another instance got there first. */
  private async create(a: { address: string; salt: Buffer; key_data: Buffer }): Promise<string | null> {
    let r: Relayed;
    try {
      r = await this.relayer.submit(
        {
          contract: this.cfg.chain.contracts.accountFactory,
          fn: 'create',
          args: [xdr.ScVal.scvBytes(a.salt).toXDR('base64'), xdr.ScVal.scvBytes(a.key_data).toXDR('base64')],
        },
        [],
        null,
      );
    } catch (err) {
      if (await this.isDeployed(a.address)) return null;
      throw err;
    }
    const created = Address.fromScVal(xdr.ScVal.fromXDR(r.returnValue!, 'base64')).toString();
    if (created !== a.address) throw new Error(`factory deployed ${created}, expected ${a.address}`);
    return r.hash;
  }

  private async deployOnce(address: string): Promise<void> {
    const a = (await this.db.query('select * from accounts where address = $1', [address])).rows[0];
    if (!a || a.status === 'deployed') return;
    const tx = (await this.isDeployed(address)) ? null : await this.create(a);
    await this.db.query(
      `update accounts set status = 'deployed', deploy_tx = coalesce($2, deploy_tx), deployed_at = now(), last_error = null where address = $1`,
      [address, tx],
    );
    this.log?.info({ address, tx }, 'account deployed');
    await this.linkVerification(a.user_id, a.org_id);
    if (this.intake?.configured) {
      try {
        await this.intake.provision(address);
      } catch (err) {
        this.log?.error({ address, err: (err as Error).message }, 'deposit intake after deploy failed');
      }
    }
  }

  /** Writes an approved verification on-chain once its subject has a live account. */
  async linkVerification(userId: string | null, orgId: string | null): Promise<void> {
    const v = (
      await this.db.query(
        `select id from verifications where status = 'approved' and onchain_at is null and ${orgId ? 'org_id = $1' : 'user_id = $1 and org_id is null'}
         order by created_at desc limit 1`,
        [orgId ?? userId],
      )
    ).rows[0];
    if (v) await this.kyc.syncOnChain(v.id);
  }

  /** Deploys every pending account; failures are kept for the next pass. */
  async deployPending(): Promise<void> {
    const pending = (await this.db.query(`select address from accounts where status = 'pending' order by created_at limit 20`)).rows;
    for (const { address } of pending) {
      try {
        await this.deploy(address);
      } catch (err) {
        await this.db.query('update accounts set last_error = $2 where address = $1', [address, (err as Error).message]);
        this.log?.error({ address, err: (err as Error).message }, 'account deployment failed');
      }
    }
  }
}
