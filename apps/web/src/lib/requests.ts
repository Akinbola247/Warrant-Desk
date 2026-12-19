/**
 * Requests waiting for approval: calls from an organization's account that
 * its team needs more than one person for.
 *
 * What a request does is read from the signed calls themselves, never from
 * its title: the recipient and amount of each payment, and each change to
 * the account. A private payment's amount is not in the call in the clear;
 * it is the drop in the account's balance, which the payment carries
 * encrypted to the account's own key, so an officer who holds that key sees
 * it here and the server never does.
 */
import { useQuery } from '@tanstack/react-query';
import type { xdr as Xdr } from '@stellar/stellar-sdk';
import { type AccountRow, type Ask, api, chain, signEntries } from './client';
import { anchorToken, bankAnchor } from './anchor';

export interface RequestItem {
  contract: string;
  fn: string;
  args: string[];
  /** The authorization entries signed so far; empty once the request is closed. */
  auth: string[];
  anchor?: { id: string };
}

export interface Request {
  id: string;
  account: string;
  kind: Ask['kind'];
  title: string;
  status: 'waiting' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'expired';
  error: string | null;
  createdAt: string;
  createdBy: string | null;
  createdById: string | null;
  closedAt: string | null;
  /** The ledger after which the signatures no longer count. */
  validUntil: number;
  approvedBy: string[];
  /** How many people the team needs, and whether the account's creator must be one. Null once closed. */
  needs: { people: number; admin: boolean } | null;
  have: number;
  creatorSigned: boolean;
  signedByMe: boolean;
  canCancel: boolean;
  /** Transactions sent, in order. */
  sent: string[];
  items: RequestItem[];
}

export const useRequests = (orgId: string, enabled = true) =>
  useQuery({
    queryKey: ['approvals', orgId],
    queryFn: () => api<{ ledger: number; approvals: Request[] }>(`/orgs/${orgId}/approvals`),
    enabled: Boolean(orgId) && enabled,
    // Faster while something is open: another officer may approve it any moment.
    refetchInterval: (q) => (q.state.data?.approvals.some((a) => a.status === 'waiting' || a.status === 'sending') ? 5_000 : 60_000),
  });

/** A request that moves money and is still open: the balance must not change under it. */
export const isOpenPayment = (r: Request) => (r.status === 'waiting' || r.status === 'sending') && r.kind !== 'team';

export interface Line {
  what: string;
  /** Who receives it, for a payment. */
  to?: string;
  /** The amount; null for a private amount this person cannot open yet. */
  amount?: bigint | null;
  /** Something that does not add up: the request should not be approved. */
  problem?: string;
}

/**
 * What each call of a request does, in order. `spend` is the account's
 * private balance as it stands and `vk` its viewing key, when this person
 * holds them; `names` names officers by their own account.
 */
export async function describe(r: Request, opts: { spend?: bigint; vk?: bigint; names: Map<string, string> }): Promise<Line[]> {
  const [{ scValToNative, xdr }, { openCheckpoint, bytesToBigint }] = await Promise.all([import('@stellar/stellar-sdk'), import('@warrant-desk/sdk')]);
  const t = chain.contracts;
  const val = (a: string) => xdr.ScVal.fromXDR(a, 'base64');
  const native = (a: string) => scValToNative(val(a)) as unknown;
  const nameOf = (address: string) => opts.names.get(address) ?? 'an officer';
  // The balance a payment leaves, from the encrypted balance it carries.
  const after = (envelope: string): bigint | null => {
    if (opts.vk === undefined) return null;
    const outer = val(envelope);
    if (outer.type !== 'scvBytes') return null;
    const env = xdr.ScVal.fromXDR(Buffer.from(outer.bytes.value));
    const field = (m: Xdr.ScVal | undefined, k: string) =>
      (m?.type === 'scvMap' ? (m.map ?? []) : []).find((e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === k)?.val;
    const payload = field(env, 'payload');
    const bTilde = field(payload, 'b_tilde');
    const sigma = field(payload, 'sigma');
    if (bTilde?.type !== 'scvBytes' || sigma?.type !== 'scvBytes') return null;
    return openCheckpoint(opts.vk, bytesToBigint(new Uint8Array(sigma.bytes.value)), bytesToBigint(new Uint8Array(bTilde.bytes.value))).v;
  };
  let balance = opts.spend;
  const lines: Line[] = [];
  for (const it of r.items) {
    if (it.contract === t.token && it.fn === 'confidential_transfer') {
      const to = String(native(it.args[1]));
      const left = balance === undefined ? null : after(it.args[2]);
      if (left === null || balance === undefined) {
        lines.push({ what: 'Private payment', to, amount: null });
        balance = undefined;
        continue;
      }
      const amount = balance - left;
      lines.push({ what: 'Private payment', to, amount, ...(amount <= 0n ? { problem: 'This payment does not match the balance as it is now. It cannot go through; cancel it and pay again.' } : {}) });
      balance = left;
    } else if (it.contract === t.token && it.fn === 'withdraw') {
      const to = String(native(it.args[1]));
      const amount = BigInt(native(it.args[2]) as bigint);
      const left = balance === undefined ? null : after(it.args[3]);
      const mismatch = left !== null && balance !== undefined && balance - left !== amount;
      lines.push({
        what: to === r.account ? 'Move out of the private balance, into this account as public money' : 'Withdrawal. The amount becomes public',
        to: to === r.account ? undefined : to,
        amount,
        ...(mismatch ? { problem: 'This withdrawal does not match the balance as it is now. It cannot go through; cancel it and try again.' } : {}),
      });
      balance = left ?? undefined;
    } else if (it.contract === t.usdc && it.fn === 'transfer') {
      lines.push({ what: it.anchor && bankAnchor ? `To a bank, through ${bankAnchor.name}` : 'Public USDC payment', to: String(native(it.args[1])), amount: BigInt(native(it.args[2]) as bigint) });
    } else if (it.contract === r.account) {
      lines.push({ what: accountChange(it, native, nameOf) });
    } else {
      lines.push({ what: `${it.fn.replace(/_/g, ' ')} on ${it.contract.slice(0, 6)}…` });
    }
  }
  return lines;
}

/** A change to the account itself, in words. */
function accountChange(it: RequestItem, native: (a: string) => unknown, nameOf: (a: string) => string): string {
  const signer = (a: string) => {
    const v = native(a) as unknown[];
    return Array.isArray(v) && v[0] === 'Delegated' && typeof v[1] === 'string' ? nameOf(v[1]) : 'a passkey';
  };
  switch (it.fn) {
    case 'add_signer': return `Give ${signer(it.args[1])} signing access`;
    case 'remove_signer': return 'Take an officer off the account';
    case 'add_context_rule': {
      const ctx = native(it.args[0]) as unknown[];
      return Array.isArray(ctx) && ctx[1] === bankAnchor?.webAuthContract ? `Let an officer sign in to ${bankAnchor!.name} for the account` : 'Add a signing rule';
    }
    case 'remove_context_rule': return 'Remove a signing rule, such as an officer’s bank sign-in';
    case 'update_context_rule_valid_until': return 'Change when an officer’s bank sign-in ends';
    case 'add_policy': return 'Set up the team';
    case 'execute': {
      const fn = String(native(it.args[1]));
      const args = native(it.args[2]) as unknown[];
      if (fn === 'set_threshold') {
        const n = Number(args[2]);
        return n === 1 ? 'Let one person pay alone' : `Payments need ${n} people`;
      }
      if (fn === 'set_end') {
        const who = Array.isArray(args[2]) && args[2][0] === 'Delegated' ? nameOf(String(args[2][1])) : 'an officer';
        return args[3] === null || args[3] === undefined ? `${who}’s access no longer ends` : `${who}’s access ends on a set day`;
      }
      return `Team: ${fn.replace(/_/g, ' ')}`;
    }
    default: return it.fn.replace(/_/g, ' ');
  }
}

/**
 * Approves every call of a request with this person's passkey, one prompt
 * per call; the server sends them once the team's rule is met. A bank
 * withdrawal also takes this account's current sign-in with the anchor, so
 * the anchor can be asked again whether it is still waiting for the payment.
 */
export async function approve(account: AccountRow, r: Request, latestLedger: number, progress: (s: string) => void) {
  const [{ Address, xdr }, { addressCredentials }] = await Promise.all([import('@stellar/stellar-sdk'), import('@warrant-desk/chain')]);
  const items = [];
  for (let i = 0; i < r.items.length; i++) {
    const it = r.items[i];
    const entries = it.auth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'));
    const mine = entries.find((e) => {
      const c = addressCredentials(e.credentials);
      return c && Address.fromScAddress(c.address).toString() === r.account;
    });
    if (!mine) throw new Error('This request is missing the account’s signature. Ask for it again.');
    const until = addressCredentials(mine.credentials)!.signatureExpirationLedger;
    const anchor = it.anchor ? { id: it.anchor.id, token: await anchorToken(account, progress) } : undefined;
    progress(r.items.length > 1 ? `Confirm with your passkey (${i + 1} of ${r.items.length})` : 'Confirm with your passkey');
    const signed = await signEntries(account, mine, until, latestLedger);
    items.push({ auth: signed.map((e) => e.toXDR('base64')), ...(anchor ? { anchor } : {}) });
  }
  return api<{ id: string; status: Request['status'] }>(`/approvals/${r.id}/approve`, { items });
}

export const cancelRequest = (id: string) => api(`/approvals/${id}/cancel`, {});

/** The account's viewing key, for reading private amounts; needs the balance to be open. */
export async function viewingKey(account: AccountRow): Promise<bigint> {
  const { walletKeys } = await import('./wallet');
  return (await walletKeys(account)).vk;
}

