/**
 * Officers' access to an organization's account, in the browser.
 *
 * The officer who created the account gives another officer access by adding
 * rules to the account that hold the other officer's passkey, one per
 * contract they may call, and, for a business, by sealing the account's
 * spending key to that officer's passkey. Both are signed with the creator's
 * passkey; the API records the access once it has checked the rules on-chain.
 */
import { useQuery } from '@tanstack/react-query';
import { type AccountRow, api, chain, relay, rootSecret } from './client';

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
  access: { credentialId: string; rules: Record<string, number>; grantedAt: string; grantedBy: string | null } | null;
}

export interface Access {
  kind: 'business' | 'authority' | 'custodian' | 'operator';
  /** The contracts an officer's rules cover. */
  scope: string[];
  account: { address: string; status: string; creatorId: string | null } | null;
  members: AccessMember[];
}

export const useAccess = (orgId: string) => useQuery({ queryKey: ['access', orgId], queryFn: () => api<Access>(`/orgs/${orgId}/access`), enabled: !!orgId });

/** What a rule covers, in words. */
export function scopeLabel(contract: string): string {
  if (contract === chain.contracts.token) return 'Confidential USDC';
  if (contract === chain.contracts.usdc) return 'USDC deposits';
  if (contract === chain.contracts.registry) return 'Warrants and votes';
  return contract;
}

const short = (contract: string) => (contract === chain.contracts.token ? 'pay' : contract === chain.contracts.usdc ? 'usdc' : contract === chain.contracts.registry ? 'registry' : 'call');
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/** Publishes this passkey's sealing key, so account keys can be sealed to it. One passkey prompt. */
export async function setUpReceiving(credentialId: string) {
  const [{ sealingKeypair }, root] = await Promise.all([import('@warrant-desk/sdk'), rootSecret(base64urlToBytes(credentialId))]);
  await api(`/me/passkeys/${credentialId}/sealing-key`, { publicKey: toB64(sealingKeypair(root).publicKey) }, 'PUT');
}

function base64urlToBytes(s: string) {
  return fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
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
    if (!passkey.sealingKey) throw new Error(`${member.name} has not set up their passkey to receive the account key yet`);
    progress('Unlocking the account key with your passkey');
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
    progress(`Adding ${member.name}’s passkey for ${scopeLabel(contract).toLowerCase()}: confirm with your passkey`);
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
  progress('Recording the access');
  await api(`/orgs/${orgId}/access`, { userId: member.userId, credentialId: passkey.credentialId, rules, sealedKey });
}

/** Removes every rule holding any of `member`'s passkeys, then the record. One passkey prompt per rule. */
export async function removeAccess(orgId: string, account: AccountRow, member: AccessMember, progress: (step: string) => void) {
  const { nativeToScVal } = await import('@stellar/stellar-sdk');
  const { rules } = await api<{ rules: { id: number; contract: string }[] }>(`/orgs/${orgId}/access/${member.userId}/rules`);
  for (const r of rules) {
    progress(`Removing ${member.name}’s passkey for ${scopeLabel(r.contract).toLowerCase()}: confirm with your passkey`);
    await relay(account, { contract: account.address, fn: 'remove_context_rule', args: [nativeToScVal(r.id, { type: 'u32' })] });
  }
  progress('Recording the change');
  await api(`/orgs/${orgId}/access/${member.userId}`, undefined, 'DELETE');
}
