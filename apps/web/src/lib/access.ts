/**
 * Officers' access to an organization's account, in the browser.
 *
 * The officer who created the account gives another officer access by adding
 * their own passkey account to the account's team: the team policy on the
 * owner rule, which limits them to the organization's contracts, ends their
 * access on a date if one is set, and counts them towards approvals. For a
 * business, the account's spending key is also sealed to the officer's
 * passkey, and the officer gets one narrow rule of their own for signing in
 * to the bank anchor. Everything is signed with the creator's passkey; the
 * API records the access once it has checked the account on-chain.
 *
 * Access given before teams (rules holding the officer's passkey, one per
 * contract) still works, and can be removed.
 */
import { useQuery } from '@tanstack/react-query';
import { bankAnchor } from './anchor';
import type { xdr as Xdr } from '@stellar/stellar-sdk';
import { type AccountRow, api, chain, passkeyRoot, relay } from './client';

/** The team policy's "no end" for a member's access. */
const NO_END = 0xffffffff;

export interface AccessPasskey {
  credentialId: string;
  label: string | null;
  createdAt: string;
  /** Published once the officer has set up their passkey to receive keys. */
  sealingKey: string | null;
  /** Null for a passkey the account cannot check (not P-256). */
  keyData: string | null;
}

export interface AccessMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  creator: boolean;
  passkeys: AccessPasskey[];
  /** Their own passkey account, which approves for them on a team. */
  personal: { address: string; credentialId: string } | null;
  access: {
    credentialId: string;
    rules: Record<string, number>;
    /** On the team: their own account. Null for access given the earlier way. */
    member: string | null;
    /** Last ledger of their access on the team; null for no end. */
    validUntil: number | null;
    grantedAt: string;
    grantedBy: string | null;
  } | null;
}

export interface TeamView {
  threshold: number;
  scope: string[];
  members: { address: string; validUntil: number }[];
  /** Ends of access the policy holds, by address, including any for someone no longer on the team. */
  ends: Record<string, number>;
}

export interface Access {
  kind: 'business' | 'authority' | 'custodian' | 'operator';
  /** The contracts an officer's rules cover. */
  scope: string[];
  account: { address: string; status: string; creatorId: string | null } | null;
  members: AccessMember[];
  /** Whether this network has the team policy. */
  teams: boolean;
  /** The team on the account; null until the first officer is added. */
  team: TeamView | null;
  /** Contracts a team member also holds a narrow rule for with their passkey. */
  memberScope: string[];
}

export const useAccess = (orgId: string) => useQuery({ queryKey: ['access', orgId], queryFn: () => api<Access>(`/orgs/${orgId}/access`), enabled: !!orgId });

/** What a rule covers, in words. */
export function scopeLabel(contract: string): string {
  if (contract === chain.contracts.token) return 'Payments and withdrawals';
  if (contract === chain.contracts.usdc) return 'Moving public money in';
  if (contract === chain.contracts.registry) return 'Warrants and votes';
  if (contract === bankAnchor?.webAuthContract) return 'Bank transfers';
  return contract;
}

/** Access given before the organization's scope grew (bank transfers) lacks a rule; renewing adds it. */
export const needsRenewal = (access: Access, member: AccessMember) =>
  Boolean(member.access && (member.access.member ? access.memberScope : access.scope).some((c) => member.access!.rules[c] === undefined));

/** Access given the earlier way: rules holding the officer's passkey, not a place on the team. */
export const isOlderAccess = (member: AccessMember) => Boolean(member.access && !member.access.member);

const short = (contract: string) => (contract === chain.contracts.token ? 'pay' : contract === chain.contracts.usdc ? 'usdc' : contract === chain.contracts.registry ? 'registry' : contract === bankAnchor?.webAuthContract ? 'bank' : 'call');
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/** Publishes this passkey's sealing key, so account keys can be sealed to it. One passkey prompt. */
export async function setUpReceiving(credentialId: string) {
  return setUpReceivingAny([credentialId]);
}

/** The same, with whichever of these passkeys the person confirms with on this device. */
export async function setUpReceivingAny(credentialIds: string[]) {
  const [{ sealingKeypair }, { id, root }] = await Promise.all([import('@warrant-desk/sdk/files'), passkeyRoot(credentialIds)]);
  await api(`/me/passkeys/${id}/sealing-key`, { publicKey: toB64(sealingKeypair(root).publicKey) }, 'PUT');
}

/**
 * Gives `member` access through `passkey`. Rules already on the account for
 * that passkey (from an attempt that stopped halfway) are reused, so trying
 * again never leaves an extra rule behind.
 */
export async function giveAccess(
  orgId: string,
  account: AccountRow,
  access: Access,
  member: AccessMember,
  passkey: AccessPasskey,
  progress: (step: string) => void,
) {
  const [{ xdr, Address, nativeToScVal, scValToNative }] = await Promise.all([import('@stellar/stellar-sdk')]);
  let sealedKey;
  if (access.kind === 'business') {
    if (!passkey.sealingKey) throw new Error(`${member.name} has to set up their passkey first. Ask them to open this page.`);
    progress('Confirm with your passkey: share the balance with them');
    const [{ walletKeys }, { shareAccountKey }] = await Promise.all([import('./wallet'), import('@warrant-desk/sdk')]);
    sealedKey = shareAccountKey(await walletKeys(account), fromB64(passkey.sealingKey), account.address, passkey.credentialId);
  }
  const existing = (await api<{ rules: { id: number; contract: string; credentialId: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`)).rules.filter(
    (r) => r.credentialId === passkey.credentialId,
  );
  const rules: Record<string, number> = {};
  for (const contract of access.scope) {
    const have = existing.find((r) => r.contract === contract);
    if (have) {
      rules[contract] = have.id;
      continue;
    }
    progress(`Confirm with your passkey: ${scopeLabel(contract).toLowerCase()}`);
    const r = await relay(account, {
      contract: account.address,
      fn: 'add_context_rule',
      args: [
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), new Address(contract).toScVal()]),
        // At most 20 bytes, and enough to tell officers' rules apart on-chain.
        nativeToScVal(`o-${passkey.credentialId.slice(0, 6)}-${short(contract)}`, { type: 'string' }),
        xdr.ScVal.scvVoid(),
        xdr.ScVal.scvVec([
          xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), new Address(chain.contracts.webauthnVerifier).toScVal(), xdr.ScVal.scvBytes(Buffer.from(fromB64(passkey.keyData!)))]),
        ]),
        xdr.ScVal.scvMap([]),
      ],
    });
    rules[contract] = Number((scValToNative(xdr.ScVal.fromXDR(r.returnValue!, 'base64')) as { id: number }).id);
  }
  progress('Saving the change');
  await api(`/orgs/${orgId}/access`, { userId: member.userId, credentialId: passkey.credentialId, rules, sealedKey });
}

/** Removes every rule holding any of `member`'s passkeys, then the record. One passkey prompt per rule. */
export async function removeAccess(orgId: string, account: AccountRow, member: AccessMember, progress: (step: string) => void) {
  const { nativeToScVal } = await import('@stellar/stellar-sdk');
  const { rules } = await api<{ rules: { id: number; contract: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`);
  for (const r of rules) {
    progress(`Confirm with your passkey: remove ${scopeLabel(r.contract).toLowerCase()}`);
    await relay(account, { contract: account.address, fn: 'remove_context_rule', args: [nativeToScVal(r.id, { type: 'u32' })] });
  }
  progress('Saving the change');
  await api(`/orgs/${orgId}/access/${member.userId}`, undefined, 'DELETE');
}

// ------------------------------------------------------------ the team

const u32 = async (n: number) => (await import('@stellar/stellar-sdk')).xdr.ScVal.scvU32(n);

/** A call to the team policy, made by the account through its `execute`. */
async function teamCall(account: AccountRow, fn: string, args: Xdr.ScVal[]) {
  const { Address, xdr } = await import('@stellar/stellar-sdk');
  return relay(account, {
    contract: account.address,
    fn: 'execute',
    args: [
      new Address(chain.contracts.team!).toScVal(),
      xdr.ScVal.scvSymbol(fn),
      xdr.ScVal.scvVec([new Address(account.address).toScVal(), xdr.ScVal.scvU32(0), ...args]),
    ],
  });
}

const endArg = async (until: number | null) => (until === null ? (await import('@stellar/stellar-sdk')).xdr.ScVal.scvVoid() : u32(until));

/**
 * Adds `member` to the account's team, or changes when their access ends.
 * `until` is the last ledger of their access; null for no end. Steps already
 * done (by an earlier attempt, or for someone already on the team) are skipped.
 */
export async function giveTeamAccess(
  orgId: string,
  account: AccountRow,
  access: Access,
  member: AccessMember,
  until: number | null,
  progress: (step: string) => void,
) {
  const { Address, nativeToScVal, scValToNative, xdr } = await import('@stellar/stellar-sdk');
  const { delegatedSigner, teamParams, teamSetup } = await import('@warrant-desk/chain');
  const personal = member.personal;
  if (!personal) throw new Error(`${member.name} has no account of their own yet. Ask them to sign in once.`);
  const passkey = member.passkeys.find((p) => p.credentialId === personal.credentialId);
  if (!passkey?.keyData) throw new Error(`${member.name}’s passkey cannot sign for an account.`);
  let sealedKey;
  if (access.kind === 'business') {
    if (!passkey.sealingKey) throw new Error(`${member.name} has to set up their passkey first. Ask them to open this page.`);
    progress('Confirm with your passkey: share the balance with them');
    const [{ walletKeys }, { shareAccountKey }] = await Promise.all([import('./wallet'), import('@warrant-desk/sdk')]);
    sealedKey = shareAccountKey(await walletKeys(account), fromB64(passkey.sealingKey), account.address, passkey.credentialId);
  }
  if (!access.team) {
    progress('Confirm with your passkey: set up the team');
    const setup = teamSetup(access.kind, account.address, chain.contracts, bankAnchor?.webAuthContract);
    await relay(account, { contract: account.address, fn: 'add_policy', args: [await u32(0), new Address(chain.contracts.team!).toScVal(), teamParams(setup)] });
  }
  const signer = delegatedSigner(personal.address);
  const onTeam = access.team?.members.find((m) => m.address === personal.address);
  const current = onTeam ? onTeam.validUntil : access.team?.ends[personal.address];
  // The end first, so that access is limited from the moment it starts. An end left
  // from an earlier time on the team is cleared.
  if ((until ?? NO_END) !== (current ?? NO_END) && !(until === null && current === undefined)) {
    progress('Confirm with your passkey: when their access ends');
    await teamCall(account, 'set_end', [signer, await endArg(until)]);
  }
  if (!onTeam) {
    progress('Confirm with your passkey: add them to the account');
    await relay(account, { contract: account.address, fn: 'add_signer', args: [await u32(0), signer] });
  }
  // The narrow rules a member holds with their passkey, ending with their access.
  const rules: Record<string, number> = {};
  const existing = (await api<{ rules: { id: number; contract: string; credentialId: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`)).rules.filter(
    (r) => r.credentialId === passkey.credentialId,
  );
  for (const contract of access.memberScope) {
    const have = existing.find((r) => r.contract === contract);
    if (have) {
      rules[contract] = have.id;
      if ((member.access?.validUntil ?? null) !== until || !member.access) {
        progress(`Confirm with your passkey: ${scopeLabel(contract).toLowerCase()}, until the same day`);
        await relay(account, { contract: account.address, fn: 'update_context_rule_valid_until', args: [await u32(have.id), await endArg(until)] });
      }
      continue;
    }
    progress(`Confirm with your passkey: ${scopeLabel(contract).toLowerCase()}`);
    const r = await relay(account, {
      contract: account.address,
      fn: 'add_context_rule',
      args: [
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), new Address(contract).toScVal()]),
        nativeToScVal(`m-${passkey.credentialId.slice(0, 6)}-${short(contract)}`, { type: 'string' }),
        await endArg(until),
        xdr.ScVal.scvVec([
          xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), new Address(chain.contracts.webauthnVerifier).toScVal(), xdr.ScVal.scvBytes(Buffer.from(fromB64(passkey.keyData)))]),
        ]),
        xdr.ScVal.scvMap([]),
      ],
    });
    rules[contract] = Number((scValToNative(xdr.ScVal.fromXDR(r.returnValue!, 'base64')) as { id: number }).id);
  }
  progress('Saving the change');
  await api(`/orgs/${orgId}/access`, { userId: member.userId, credentialId: passkey.credentialId, member: personal.address, validUntil: until, rules, sealedKey });
}

/** Takes `member` off the team and removes the rules holding their passkeys, then the record. */
export async function removeTeamAccess(orgId: string, account: AccountRow, access: Access, member: AccessMember, progress: (step: string) => void) {
  const { nativeToScVal, scValToNative } = await import('@stellar/stellar-sdk');
  const { delegatedSigner, simulate } = await import('@warrant-desk/chain');
  const address = member.access?.member ?? member.personal?.address;
  if (address && access.team?.members.some((m) => m.address === address)) {
    const id = Number(scValToNative((await simulate(chain, account.address, 'get_signer_id', [delegatedSigner(address)]))!));
    progress('Confirm with your passkey: take them off the account');
    await relay(account, { contract: account.address, fn: 'remove_signer', args: [await u32(0), await u32(id)] });
  }
  const { rules } = await api<{ rules: { id: number; contract: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`);
  for (const r of rules) {
    progress(`Confirm with your passkey: remove ${scopeLabel(r.contract).toLowerCase()}`);
    await relay(account, { contract: account.address, fn: 'remove_context_rule', args: [nativeToScVal(r.id, { type: 'u32' })] });
  }
  progress('Saving the change');
  await api(`/orgs/${orgId}/access/${member.userId}`, undefined, 'DELETE');
}
