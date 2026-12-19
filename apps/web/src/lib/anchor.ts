/**
 * Bank transfers through the network's Stellar anchor (SEP-24), signed in
 * with the account's passkey (SEP-45). The anchor's own page collects the
 * amount and bank details; this side signs in, opens that page, follows the
 * transfer, and pays the anchor when it is waiting for a withdrawal.
 *
 * The anchor's token is kept per account for its lifetime (a day on the test
 * anchor), so following a transfer does not ask for the passkey again.
 */
import { anchorFor } from '@warrant-desk/chain/deployment';
import type { AnchorClient, AnchorTransaction } from '@warrant-desk/chain';
import { type AccountRow, chain, signEntry } from './client';

/** The anchor this deployment works with, or null where there is none. */
export const bankAnchor = anchorFor(chain.networkPassphrase);

let client: Promise<AnchorClient> | null = null;
export function anchorClient(): Promise<AnchorClient> {
  if (!bankAnchor) return Promise.reject(new Error('Bank transfers are not available here.'));
  client ??= import('@warrant-desk/chain').then(({ AnchorClient: C }) => C.connect(bankAnchor));
  client.catch(() => (client = null));
  return client;
}

const tokenKey = (account: string) => `wd-anchor:${bankAnchor?.domain}:${account}`;

/** The anchor token stored for this account, while it has more than a minute left. */
export function storedToken(account: string): string | null {
  try {
    const raw = localStorage.getItem(tokenKey(account));
    if (!raw) return null;
    const { token, sub, exp } = JSON.parse(raw) as { token: string; sub: string; exp: number };
    if (sub !== account || exp * 1000 < Date.now() + 60_000) {
      localStorage.removeItem(tokenKey(account));
      return null;
    }
    return token;
  } catch {
    return null;
  }
}

export function forgetToken(account: string) {
  try {
    localStorage.removeItem(tokenKey(account));
  } catch {
    // nothing stored
  }
}

/** Why an officer's passkey cannot sign in to the anchor, in words. */
export const NOT_COVERED = 'Your signing access was given before bank transfers were added. Ask the person who created the account to renew it on the Signing access tab.';

/**
 * A token for `account` with the anchor: the stored one, or a new SEP-45
 * sign-in. The challenge is checked before it is signed (see `checkChallenge`):
 * the passkey only ever authorizes the anchor's `web_auth_verify` for this account.
 */
export async function anchorToken(account: AccountRow, progress?: (s: string) => void): Promise<string> {
  const have = storedToken(account.address);
  if (have) return have;
  const c = await anchorClient();
  progress?.(`Confirm with your passkey: sign in to ${c.config.name}`);
  const [{ tokenClaims, rpcServer }, { entries, mine }] = await Promise.all([import('@warrant-desk/chain'), c.challenge(account.address, chain.networkPassphrase)]);
  const latest = (await rpcServer(chain).getLatestLedger()).sequence;
  const signed = await signEntry(account, mine, latest + 60).catch((err) => {
    if (err instanceof Error && /does not cover/.test(err.message)) throw new Error(NOT_COVERED);
    throw err;
  });
  const token = await c.token(entries.map((e) => (e === mine ? signed : e)));
  const { sub, exp } = tokenClaims(token);
  if (sub !== account.address) throw new Error(`${c.config.name} signed in another account.`);
  try {
    localStorage.setItem(tokenKey(account.address), JSON.stringify({ token, sub, exp }));
  } catch {
    // private browsing: the token lasts for this page only
  }
  return token;
}

/** Runs an anchor call, signing in again once if the anchor no longer accepts the stored token. */
export async function withToken<T>(account: AccountRow, fn: (token: string) => Promise<T>, progress?: (s: string) => void): Promise<T> {
  const token = await anchorToken(account, progress);
  try {
    return await fn(token);
  } catch (err) {
    if ((err as { status?: number }).status !== 403 && (err as { status?: number }).status !== 401) throw err;
    forgetToken(account.address);
    return fn(await anchorToken(account, progress));
  }
}

export type { AnchorTransaction };

/** A transfer still in progress on the anchor's side. */
export const isFinal = (t: AnchorTransaction) => ['completed', 'refunded', 'expired', 'error', 'no_market', 'too_small', 'too_large'].includes(t.status);

/** What a status means for the person, in words. */
export function statusWords(t: AnchorTransaction, name: string): string {
  const deposit = t.kind === 'deposit';
  switch (t.status) {
    case 'incomplete': return `Waiting for you to finish ${name}’s form`;
    case 'pending_user_transfer_start': return deposit ? 'Waiting for your bank transfer to reach the anchor' : `${name} is waiting for the USDC`;
    case 'pending_user_transfer_complete': return deposit ? 'Your bank transfer reached the anchor' : 'The bank payout is ready to collect';
    case 'pending_external': return deposit ? 'The bank transfer is on its way' : 'The anchor is paying your bank';
    case 'pending_anchor': return deposit ? 'The anchor is sending the USDC' : 'The anchor received the USDC and is processing it';
    case 'pending_stellar': return 'Stellar is confirming the transfer';
    case 'pending_trust': return 'Waiting for the account to accept USDC';
    case 'pending_user': return `${name} needs something from you. Open its page`;
    case 'completed': return deposit ? 'The USDC arrived' : 'Paid out to your bank';
    case 'refunded': return 'Refunded';
    case 'expired': return 'Expired before it was finished';
    case 'error': return t.message ? `${name} reported a problem: ${t.message}` : `${name} reported a problem`;
    default: return t.message ?? t.status.replace(/_/g, ' ');
  }
}
