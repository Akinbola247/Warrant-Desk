/**
 * Officers' access to an organization's account.
 *
 * The account is created with one passkey, its creator's, under the `owner`
 * rule. The creator gives another officer access by adding context rules to
 * the account, one per contract the officer may call, each holding only the
 * officer's passkey. The rules are scoped: an officer can pay or file, but
 * cannot call the account itself, so cannot add, remove or change signers.
 * For an account that holds a confidential balance, the creator also seals
 * the account's spending key to the officer's passkey.
 *
 * Access given through the account's team policy instead adds the officer's
 * own passkey account to the owner rule as a delegated signer, with the end
 * of their access if it has one; the policy limits them to the
 * organization's contracts and counts them towards approvals.
 *
 * The API records access only after checking the rules on-chain, and stops
 * recording it only once they are gone, so its view follows the account.
 */
import { Contract, rpc, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { NO_END, type Team, anchorFor, passkeyKeyData, read, readTeam } from '@warrant-desk/chain';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { uncompressedFromCose } from './accounts.js';

export type OrgKind = 'business' | 'authority' | 'custodian' | 'operator';

/**
 * The rules a team member also holds with their own passkey: the bank
 * anchor's sign-in contract, for a business. An anchor's sign-in (SEP-45)
 * takes only the account's own entry, so it cannot carry the approval of the
 * member's own account; this rule covers that one contract and nothing else.
 */
export function memberRulesFor(kind: OrgKind, chain: Config['chain']): string[] {
  const anchor = anchorFor(chain.networkPassphrase);
  return kind === 'business' && anchor ? [anchor.webAuthContract] : [];
}

/** The contracts an officer's rules cover, by organization kind. */
export function scopeFor(kind: OrgKind, chain: Config['chain']): string[] {
  // Businesses hold and pay a confidential balance: the token, and USDC for
  // deposits (the token moves USDC from the account) and payments to a bank
  // anchor; and the anchor's sign-in contract, so an officer can start a bank
  // transfer. Everyone else acts on the registry: authorities file, custodians vote.
  const anchor = anchorFor(chain.networkPassphrase);
  return kind === 'business'
    ? [chain.contracts.token, chain.contracts.usdc, ...(anchor ? [anchor.webAuthContract] : [])]
    : [chain.contracts.registry];
}

/** The account key data of a passkey, as the account stores it in a signer. */
export function keyDataOf(publicKeyCose: Uint8Array, credentialId: string): Buffer {
  return Buffer.from(passkeyKeyData(uncompressedFromCose(publicKeyCose), Buffer.from(credentialId, 'base64url')));
}

interface OnChainRule {
  id: number;
  context_type: { tag: string; values?: unknown[] };
  signers: { tag: string; values: [string, Uint8Array?] }[];
  policies: unknown[];
  valid_until: number | null | undefined;
}

/** The rule, or null when the account has no rule with that id. */
async function ruleOf(cfg: Config, account: string, id: number): Promise<OnChainRule | null> {
  try {
    return await read<OnChainRule>(cfg.chain, account, 'get_context_rule', { context_rule_id: id });
  } catch (err) {
    // 3000: the smart account's "context rule not found".
    if ((err as { code?: number }).code === 3000) return null;
    throw err;
  }
}

/**
 * Checks that each `rules[contract]` exists on the account, is scoped to that
 * contract, has no policies, ends at `validUntil` (null: no end), and holds
 * exactly the officer's passkey. Returns what is wrong, or null.
 */
export async function checkRules(cfg: Config, account: string, rules: Record<string, number>, keyData: Buffer, validUntil: number | null = null): Promise<string | null> {
  for (const [contract, id] of Object.entries(rules)) {
    const r = await ruleOf(cfg, account, id);
    if (!r) return `rule ${id} is not on the account`;
    if (r.context_type.tag !== 'CallContract' || r.context_type.values?.[0] !== contract) return `rule ${id} is not scoped to ${contract}`;
    if (r.policies.length) return `rule ${id} has policies`;
    if ((r.valid_until ?? null) !== validUntil) return `rule ${id} ends at a different time`;
    const [signer] = r.signers;
    if (
      r.signers.length !== 1 ||
      signer.tag !== 'External' ||
      signer.values[0] !== cfg.chain.contracts.webauthnVerifier ||
      !Buffer.from(signer.values[1]!).equals(keyData)
    ) {
      return `rule ${id} does not hold exactly this officer's passkey`;
    }
  }
  return null;
}

/** The team on the account's owner rule, or null when there is none (or no team policy on this network). */
export async function teamOf(cfg: Config, account: string): Promise<Team | null> {
  if (!cfg.chain.contracts.team) return null;
  return readTeam(cfg.chain, cfg.chain.contracts.team, account);
}

/**
 * Checks that the team on the account has `member` with access ending at
 * `validUntil` (null: no end), and that the owner rule holds them as a
 * delegated signer. Returns what is wrong, or null.
 */
export async function checkMember(cfg: Config, account: string, member: string, validUntil: number | null): Promise<string | null> {
  const team = await teamOf(cfg, account);
  if (!team) return 'the account has no team';
  const m = team.members.find((x) => x.address === member);
  if (!m) return `${member} is not on the team`;
  if (m.validUntil !== (validUntil ?? NO_END)) return 'their access ends at a different time on the account';
  const owner = await ruleOf(cfg, account, 0);
  if (!owner?.signers.some((s) => s.tag === 'Delegated' && s.values[0] === member)) return 'the owner rule does not hold them';
  return null;
}

/** Whether the account still names `member` anywhere: on the team, or on its owner rule. */
export async function stillMember(cfg: Config, account: string, member: string): Promise<boolean> {
  const team = await teamOf(cfg, account);
  if (team?.members.some((x) => x.address === member)) return true;
  const owner = await ruleOf(cfg, account, 0);
  return Boolean(owner?.signers.some((s) => s.tag === 'Delegated' && s.values[0] === member));
}

/** The id the account will give its next rule: every rule it has had is below it. */
async function nextRuleId(cfg: Config, account: string): Promise<number> {
  const r = await new rpc.Server(cfg.chain.rpcUrl).getLedgerEntries(new Contract(account).getFootprint());
  const entry = r.entries[0];
  if (!entry) throw new Error(`account ${account} is not on the ledger`);
  // The instance's storage map is keyed by the account's storage enum; the
  // rule counter is under `NextId`, an enum key that encodes as ["NextId"].
  const instance = (entry.val.value as xdr.ContractDataEntry).val.value as xdr.ScContractInstance;
  for (const e of (instance.storage ?? []) as xdr.ScMapEntry[]) {
    const k = scValToNative(e.key);
    if (Array.isArray(k) && k[0] === 'NextId') return Number(scValToNative(e.val));
  }
  return 1;
}

/**
 * Every rule on the account that holds exactly this passkey and nothing else,
 * by contract. Finds rules the API has no record of, such as one left by a
 * grant that failed halfway, so access can be reused and fully removed.
 */
export async function rulesHolding(cfg: Config, account: string, keyData: Buffer): Promise<{ id: number; contract: string }[]> {
  const out: { id: number; contract: string }[] = [];
  const next = await nextRuleId(cfg, account);
  for (let id = 1; id < next; id++) {
    const r = await ruleOf(cfg, account, id);
    const [signer] = r?.signers ?? [];
    if (
      r?.context_type.tag === 'CallContract' &&
      r.signers.length === 1 &&
      signer.tag === 'External' &&
      signer.values[0] === cfg.chain.contracts.webauthnVerifier &&
      Buffer.from(signer.values[1]!).equals(keyData)
    ) {
      out.push({ id, contract: r.context_type.values![0] as string });
    }
  }
  return out;
}

/** Who can sign for an organization's account, for its settings page. */
export async function accessOf(db: Db, cfg: Config, orgId: string) {
  const org = (await db.query('select id, kind from organizations where id = $1', [orgId])).rows[0];
  const account = (
    await db.query(
      `select a.address, a.status, a.credential_id, p.user_id as creator_id
       from accounts a left join passkeys p on p.credential_id = a.credential_id
       where a.org_id = $1`,
      [orgId],
    )
  ).rows[0];
  const members = (
    await db.query(
      `select u.id as user_id, u.name, u.email, m.role,
              (select json_build_object('address', pa.address, 'credentialId', pa.credential_id) from accounts pa
               where pa.user_id = u.id and pa.org_id is null and pa.status = 'deployed' order by pa.created_at limit 1) as personal,
              coalesce(json_agg(json_build_object(
                'credentialId', p.credential_id, 'label', p.label, 'createdAt', p.created_at,
                'sealingKey', p.sealing_key, 'publicKey', encode(p.public_key, 'base64')
              ) order by p.created_at) filter (where p.credential_id is not null), '[]') as passkeys
       from memberships m join users u on u.id = m.user_id
       left join passkeys p on p.user_id = u.id
       where m.org_id = $1 group by u.id, m.role order by u.name`,
      [orgId],
    )
  ).rows;
  const grants = account
    ? (
        await db.query(
          `select s.user_id, s.credential_id, s.rules, s.member, s.valid_until, s.granted_at, g.name as granted_by_name
           from account_signers s left join users g on g.id = s.granted_by where s.account = $1`,
          [account.address],
        )
      ).rows
    : [];
  // The team is read from the account itself; an account the chain cannot answer for shows none.
  const onChain = account?.status === 'deployed' ? await teamOf(cfg, account.address).catch(() => null) : null;
  const team = onChain && { ...onChain, ends: Object.fromEntries(onChain.ends) };
  return {
    kind: org.kind as OrgKind,
    scope: scopeFor(org.kind, cfg.chain),
    teams: Boolean(cfg.chain.contracts.team),
    team,
    /** For a team member: the contracts they also hold a rule for with their passkey. */
    memberScope: memberRulesFor(org.kind, cfg.chain),
    account: account ? { address: account.address as string, status: account.status as string, creatorId: account.creator_id as string | null } : null,
    members: members.map((m) => {
      const grant = grants.find((g) => g.user_id === m.user_id);
      return {
        userId: m.user_id as string,
        name: m.name as string,
        email: m.email as string,
        role: m.role as string,
        creator: account?.creator_id === m.user_id,
        /** Their own passkey account, which approves for them as a team member. */
        personal: (m.personal as { address: string; credentialId: string } | null) ?? null,
        passkeys: (m.passkeys as { credentialId: string; label: string | null; createdAt: string; sealingKey: string | null; publicKey: string }[]).map((p) => ({
          credentialId: p.credentialId,
          label: p.label,
          createdAt: p.createdAt,
          sealingKey: p.sealingKey,
          // Null for a passkey the account's verifier cannot check (not P-256).
          keyData: (() => {
            try {
              return keyDataOf(Buffer.from(p.publicKey, 'base64'), p.credentialId).toString('base64');
            } catch {
              return null;
            }
          })(),
        })),
        access: grant
          ? {
              credentialId: grant.credential_id as string,
              rules: grant.rules as Record<string, number>,
              member: (grant.member as string | null) ?? null,
              validUntil: grant.valid_until == null ? null : Number(grant.valid_until),
              grantedAt: grant.granted_at as string,
              grantedBy: grant.granted_by_name as string | null,
            }
          : null,
      };
    }),
  };
}
