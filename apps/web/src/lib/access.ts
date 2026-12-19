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
import { type AccountRow, type ContractCall, api, askApproval, chain, passkeyRoot, relay, signCall } from './client';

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
async function teamCallOf(account: AccountRow, fn: string, args: Xdr.ScVal[]): Promise<ContractCall> {
  const { Address, xdr } = await import('@stellar/stellar-sdk');
  return {
    contract: account.address,
    fn: 'execute',
    args: [
      new Address(chain.contracts.team!).toScVal(),
      xdr.ScVal.scvSymbol(fn),
      xdr.ScVal.scvVec([new Address(account.address).toScVal(), xdr.ScVal.scvU32(0), ...args]),
    ],
  };
}

const endArg = async (until: number | null) => (until === null ? (await import('@stellar/stellar-sdk')).xdr.ScVal.scvVoid() : u32(until));

/**
 * Whether a change to the account waits for another officer: payments need
 * two people, and someone besides the creator has access to approve it. The
 * creator alone can change the account again once nobody else has access.
 */
export function changesNeedApproval(access: Access, ledger: number): boolean {
  const t = access.team;
  if (!t) return false;
  return Math.min(t.threshold, 1 + t.members.filter((m) => m.validUntil >= ledger).length) > 1;
}

/** One change to the account, and what to tell the person while their passkey signs it. */
interface Step {
  label: string;
  call: ContractCall;
  /** For a rule added for this contract: its id is in the result. */
  rule?: string;
}

/**
 * Makes changes to the account one by one, or, when they need another
 * officer, signs them all and asks for approval as one request (`after` is
 * what the API records once they land). Returns the results, or the request.
 */
async function apply(account: AccountRow, steps: Step[], approval: { title: string; after: unknown } | null, progress: (step: string) => void) {
  if (approval) {
    const signed = [];
    for (const [i, s] of steps.entries()) {
      progress(`Confirm with your passkey${steps.length > 1 ? ` (${i + 1} of ${steps.length})` : ''}: ${s.label}`);
      signed.push(await signCall(account, s.call));
    }
    progress('Asking another officer to approve it');
    return { asked: await askApproval(account.address, { kind: 'team', title: approval.title }, signed, approval.after) };
  }
  const { scValToNative, xdr } = await import('@stellar/stellar-sdk');
  const rules: Record<string, number> = {};
  for (const s of steps) {
    progress(`Confirm with your passkey: ${s.label}`);
    const r = await relay(account, s.call);
    if (s.rule) rules[s.rule] = Number((scValToNative(xdr.ScVal.fromXDR(r.returnValue!, 'base64')) as { id: number }).id);
  }
  return { rules };
}

/** What became of a change: made, or waiting for another officer's approval. */
export type Outcome = 'done' | 'asked';

/**
 * Adds `member` to the account's team, or changes when their access ends.
 * `until` is the last ledger of their access; null for no end. Steps already
 * done (by an earlier attempt, or for someone already on the team) are skipped.
 * When changes to the account need another officer, the steps wait for their
 * approval and the API records the access once they land.
 */
export async function giveTeamAccess(
  orgId: string,
  account: AccountRow,
  access: Access,
  member: AccessMember,
  until: number | null,
  progress: (step: string) => void,
  ledger = 0,
): Promise<Outcome> {
  const { Address, nativeToScVal, xdr } = await import('@stellar/stellar-sdk');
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
  const steps: Step[] = [];
  if (!access.team) {
    const setup = teamSetup(access.kind, account.address, chain.contracts, bankAnchor?.webAuthContract);
    steps.push({ label: 'set up the team', call: { contract: account.address, fn: 'add_policy', args: [await u32(0), new Address(chain.contracts.team!).toScVal(), teamParams(setup)] } });
  }
  const signer = delegatedSigner(personal.address);
  const onTeam = access.team?.members.find((m) => m.address === personal.address);
  const current = onTeam ? onTeam.validUntil : access.team?.ends[personal.address];
  // The end first, so that access is limited from the moment it starts. An end left
  // from an earlier time on the team is cleared.
  if ((until ?? NO_END) !== (current ?? NO_END) && !(until === null && current === undefined)) {
    steps.push({ label: 'when their access ends', call: await teamCallOf(account, 'set_end', [signer, await endArg(until)]) });
  }
  if (!onTeam) steps.push({ label: 'add them to the account', call: { contract: account.address, fn: 'add_signer', args: [await u32(0), signer] } });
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
        steps.push({ label: `${scopeLabel(contract).toLowerCase()}, until the same day`, call: { contract: account.address, fn: 'update_context_rule_valid_until', args: [await u32(have.id), await endArg(until)] } });
      }
      continue;
    }
    steps.push({
      label: scopeLabel(contract).toLowerCase(),
      rule: contract,
      call: {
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
      },
    });
  }
  const record = { userId: member.userId, credentialId: passkey.credentialId, member: personal.address, validUntil: until, sealedKey };
  if (changesNeedApproval(access, ledger) && steps.length) {
    const title = !member.access ? `Give ${member.name} signing access` : until === null ? `${member.name}’s access no longer ends` : `Change when ${member.name}’s access ends`;
    await apply(account, steps, { title, after: { kind: 'access', body: record } }, progress);
    return 'asked';
  }
  const done = await apply(account, steps, null, progress);
  Object.assign(rules, 'rules' in done ? done.rules : {});
  progress('Saving the change');
  await api(`/orgs/${orgId}/access`, { ...record, rules });
  return 'done';
}

/** Takes `member` off the team and removes the rules holding their passkeys, then the record. */
export async function removeTeamAccess(orgId: string, account: AccountRow, access: Access, member: AccessMember, progress: (step: string) => void, ledger = 0): Promise<Outcome> {
  const { nativeToScVal, scValToNative } = await import('@stellar/stellar-sdk');
  const { delegatedSigner, simulate } = await import('@warrant-desk/chain');
  const address = member.access?.member ?? member.personal?.address;
  const steps: Step[] = [];
  if (address && access.team?.members.some((m) => m.address === address)) {
    const id = Number(scValToNative((await simulate(chain, account.address, 'get_signer_id', [delegatedSigner(address)]))!));
    steps.push({ label: 'take them off the account', call: { contract: account.address, fn: 'remove_signer', args: [await u32(0), await u32(id)] } });
  }
  const { rules } = await api<{ rules: { id: number; contract: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`);
  for (const r of rules) steps.push({ label: `remove ${scopeLabel(r.contract).toLowerCase()}`, call: { contract: account.address, fn: 'remove_context_rule', args: [nativeToScVal(r.id, { type: 'u32' })] } });
  if (changesNeedApproval(access, ledger) && steps.length) {
    await apply(account, steps, { title: `Remove ${member.name}’s signing access`, after: { kind: 'unaccess', userId: member.userId } }, progress);
    return 'asked';
  }
  await apply(account, steps, null, progress);
  progress('Saving the change');
  await api(`/orgs/${orgId}/access/${member.userId}`, undefined, 'DELETE');
  return 'done';
}

/**
 * Sets how many people a payment from the account needs. Raising it is the
 * creator's alone; lowering it again needs another officer's approval too.
 */
export async function setThreshold(account: AccountRow, access: Access, people: number, progress: (step: string) => void, ledger = 0): Promise<Outcome> {
  const step: Step = { label: people === 1 ? 'let one person pay alone' : `payments need ${people} people`, call: await teamCallOf(account, 'set_threshold', [await u32(people)]) };
  if (changesNeedApproval(access, ledger)) {
    await apply(account, [step], { title: people === 1 ? 'Let one person pay alone' : `Payments need ${people} people`, after: undefined }, progress);
    return 'asked';
  }
  await apply(account, [step], null, progress);
  return 'done';
}

/**
 * Why payments cannot be set to need two people yet, if they cannot: every
 * officer has to be on the team (access given the earlier way would let them
 * pay alone), and two of them besides the creator, so that one officer can
 * never hold the account up alone.
 */
export function twoPeopleBlocker(access: Access, ledger: number): string | null {
  if (access.kind !== 'business' || !access.team) return 'Give an officer signing access first.';
  const older = access.members.filter(isOlderAccess);
  if (older.length) return `Renew ${older.map((m) => m.name).join(' and ')}’s access first: access given the earlier way lets them pay alone.`;
  const others = access.team.members.filter((m) => m.validUntil >= ledger).length;
  if (others < 2) return `Give at least two officers signing access first${others ? ' (one so far)' : ''}. With only one, they alone could hold up every change.`;
  return null;
}
