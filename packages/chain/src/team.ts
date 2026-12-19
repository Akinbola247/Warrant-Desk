/**
 * Organizations' accounts with a team: the `wd-team` policy on the account's
 * owner rule, the officers on that rule as delegated signers (their own
 * passkey accounts), and how many people a payment needs.
 *
 * An officer signs an organization's authorization entry in two parts, with
 * one passkey prompt:
 *  1. the organization's entry names their personal account as a
 *     `Delegated` signer, with no signature of its own;
 *  2. a second entry, for their personal account, authorizes
 *     `__check_auth(AuthDigestPreimage)` on the organization's account: the
 *     call the organization's account makes to check a delegated signer
 *     (OpenZeppelin's `require_auth_for_args`). Their passkey signs that one,
 *     under their own account's owner rule.
 * Recording simulation never produces the second entry; it is built here.
 *
 * When a payment needs two people, each signs the same entry (same nonce,
 * same expiry); `mergeSigned` puts their signatures together.
 */
import { Address, authorizeEntry, scValToNative, xdr } from '@stellar/stellar-sdk';
import { addressCredentials } from './anchor.js';
import { type Network, simulate } from './contracts.js';
import {
  type Assertion,
  OWNER_RULE,
  type PasskeySigner,
  contextContracts,
  signWithPasskey,
} from './smartAccount.js';

/** A member whose access does not end. */
export const NO_END = 0xffffffff;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
const addr = (a: string) => new Address(a).toScVal();
const ruleIdsVec = (ids: number[]) => xdr.ScVal.scvVec(ids.map((r) => xdr.ScVal.scvU32(r)));

/** `Signer::Delegated(address)`. */
export const delegatedSigner = (address: string) => xdr.ScVal.scvVec([sym('Delegated'), addr(address)]);

export interface Routine {
  contract: string;
  fn: string;
  /** The call's second argument must be this address. */
  to?: string;
}

export interface TeamSetup {
  scope: string[];
  routine: Routine[];
}

/**
 * What a team may do, by kind of organization. A business pays and withdraws
 * through the token, moves USDC in, and signs in to a bank anchor; everyone
 * else acts on the registry.
 */
export function teamSetup(
  kind: 'business' | 'authority' | 'custodian' | 'operator',
  account: string,
  c: { token: string; usdc: string; registry: string },
  anchorWebAuth?: string,
): TeamSetup {
  if (kind !== 'business') return { scope: [c.registry], routine: [] };
  return {
    scope: [c.token, c.usdc, ...(anchorWebAuth ? [anchorWebAuth] : [])],
    routine: [
      { contract: c.token, fn: 'register' },
      { contract: c.token, fn: 'merge' },
      { contract: c.token, fn: 'revoke_spender' },
      // Into the account's own balance, or out of it to its own public balance.
      { contract: c.token, fn: 'deposit', to: account },
      { contract: c.token, fn: 'withdraw', to: account },
      // The USDC a deposit moves to the token.
      { contract: c.usdc, fn: 'transfer', to: c.token },
      ...(anchorWebAuth ? [{ contract: anchorWebAuth, fn: 'web_auth_verify' }] : []),
    ],
  };
}

/** The policy's install parameters, as `add_policy` takes them. */
export function teamParams(setup: TeamSetup): xdr.ScVal {
  return struct({
    routine: xdr.ScVal.scvVec(
      setup.routine.map((r) => struct({ contract: addr(r.contract), fn_name: sym(r.fn), to: r.to ? addr(r.to) : xdr.ScVal.scvVoid() })),
    ),
    scope: xdr.ScVal.scvVec(setup.scope.map(addr)),
    threshold: xdr.ScVal.scvU32(1),
  });
}

export interface TeamMember {
  /** The member's personal account. */
  address: string;
  /** Last ledger of access; `NO_END` for none. */
  validUntil: number;
}

export interface Team extends TeamSetup {
  threshold: number;
  /** Delegated signers on the owner rule other than the creator's. */
  members: TeamMember[];
  /** Ends of access the policy holds, by address, including any for someone no longer a member. */
  ends: Map<string, number>;
}

/** The policy's `Team` value, before members are read from the rule. */
interface TeamState extends TeamSetup {
  threshold: number;
  /** The signers on the rule at install, as XDR (base64). */
  admins: string[];
  /** Ends of access by member address. */
  ends: Map<string, number>;
}

/** Parses the policy's `Team` value. */
export function parseTeam(v: xdr.ScVal | undefined): TeamState | null {
  if (!v || v.type === 'scvVoid') return null;
  const m = v.type === 'scvMap' ? (v.map ?? []) : [];
  const get = (k: string) => m.find((e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === k)?.val;
  const ends = new Map<string, number>();
  const e = get('ends');
  for (const x of e?.type === 'scvMap' ? (e.map ?? []) : []) {
    const k = scValToNative(x.key) as unknown[];
    if (k[0] === 'Delegated' && typeof k[1] === 'string') ends.set(k[1], Number(scValToNative(x.val)));
  }
  const a = get('admins');
  const routine = (scValToNative(get('routine')!) as { contract: string; fn_name: string; to?: string | null }[]).map((r) => ({
    contract: r.contract,
    fn: r.fn_name,
    ...(r.to ? { to: r.to } : {}),
  }));
  return {
    threshold: Number(scValToNative(get('threshold')!)),
    scope: scValToNative(get('scope')!) as string[],
    routine,
    admins: (a?.type === 'scvVec' ? (a.vec ?? []) : []).map((x) => Buffer.from(x.toXDR()).toString('base64')),
    ends,
  };
}

/**
 * Reads the team on an account's owner rule: the policy's state, and the
 * members, who are the delegated signers on the rule that were not there at
 * install. Null when the policy is not installed there.
 */
export async function readTeam(net: Network, team: string, account: string): Promise<Team | null> {
  const [state, rule] = await Promise.all([
    simulate(net, team, 'team', [addr(account), xdr.ScVal.scvU32(OWNER_RULE)]).then(parseTeam),
    simulate(net, account, 'get_context_rule', [xdr.ScVal.scvU32(OWNER_RULE)]),
  ]);
  if (!state) return null;
  const signers = rule?.type === 'scvMap' ? (rule.map ?? []).find((e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === 'signers')?.val : undefined;
  const members: TeamMember[] = [];
  for (const sv of signers?.type === 'scvVec' ? (signers.vec ?? []) : []) {
    if (state.admins.includes(Buffer.from(sv.toXDR()).toString('base64'))) continue;
    const k = scValToNative(sv) as unknown[];
    if (k[0] === 'Delegated' && typeof k[1] === 'string') members.push({ address: k[1], validUntil: state.ends.get(k[1]) ?? NO_END });
  }
  return { threshold: state.threshold, scope: state.scope, routine: state.routine, members, ends: state.ends };
}

export const hasAccess = (m: TeamMember, ledger: number) => m.validUntil >= ledger;

/** One context of an authorization entry, as the policy sees it. */
export interface CallContext {
  contract: string | null;
  fn: string;
  /** The second argument, when it is an address. */
  to?: string;
}

/** The contexts `__check_auth` receives for an entry, in order. */
export function callContexts(inv: xdr.SorobanAuthorizedInvocation): CallContext[] {
  const fn = inv.function;
  let here: CallContext = { contract: null, fn: '' };
  if (fn.type === 'sorobanAuthorizedFunctionTypeContractFn') {
    const c = fn.contractFn;
    const second = c.args[1];
    let to: string | undefined;
    if (second?.type === 'scvAddress') to = Address.fromScAddress(second.address).toString();
    here = { contract: Address.fromScAddress(c.contractAddress).toString(), fn: c.functionName.toString(), ...(to ? { to } : {}) };
  }
  return [here, ...inv.subInvocations.flatMap((s) => callContexts(s))];
}

export type Need = { people: number; admin: boolean };

/**
 * How many people an entry needs, and whether the creator must be one of
 * them, mirroring the policy's `enforce`. `people` is the most any context
 * needs.
 */
export function needFor(team: Team, account: string, contexts: CallContext[], ledger: number): Need {
  const withAccess = 1 + team.members.filter((m) => hasAccess(m, ledger)).length;
  let need: Need = { people: 1, admin: false };
  for (const c of contexts) {
    const routine = c.contract && team.routine.some((r) => r.contract === c.contract && r.fn === c.fn && (!r.to || r.to === c.to));
    let here: Need;
    if (c.contract === account || !c.contract || (!routine && !team.scope.includes(c.contract))) here = { people: Math.min(team.threshold, withAccess), admin: true };
    else if (routine) here = { people: 1, admin: false };
    else here = { people: team.threshold, admin: false };
    need = { people: Math.max(need.people, here.people), admin: need.admin || here.admin };
  }
  return need;
}

/** Who signed an entry: the creator (any passkey on the rule), and members by personal account. */
export function signedBy(entry: xdr.SorobanAuthorizationEntry): { admin: boolean; members: string[] } {
  const c = addressCredentials(entry.credentials);
  if (!c || c.signature.type !== 'scvMap') return { admin: false, members: [] };
  const signers = (c.signature.map ?? []).find((e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === 'signers')?.val;
  let admin = false;
  const members: string[] = [];
  for (const e of signers?.type === 'scvMap' ? (signers.map ?? []) : []) {
    const k = scValToNative(e.key) as unknown[];
    if (k[0] === 'External') admin = true;
    if (k[0] === 'Delegated' && typeof k[1] === 'string') members.push(k[1]);
  }
  return { admin, members };
}

/** Who has signed an entry and counts for the team at `ledger`: the creator once, and members with access. */
export function peopleSigned(team: Team, entry: xdr.SorobanAuthorizationEntry, ledger: number): Need & { members: string[] } {
  const s = signedBy(entry);
  const members = s.members.filter((m) => team.members.some((t) => t.address === m && hasAccess(t, ledger)));
  return { people: (s.admin ? 1 : 0) + members.length, admin: s.admin, members };
}

/** Whether the signatures `got` meet what `need` asks for. */
export const meets = (need: Need, got: Need) => got.people >= need.people && (!need.admin || got.admin);

// ------------------------------------------------------------ signing as a member

/** The `__check_auth` call an organization's account makes to its delegated signer. */
function delegateInvocation(account: string, payload: Uint8Array, ruleIds: number[]): xdr.SorobanAuthorizedInvocation {
  const preimage = struct({ account: addr(account), context_rule_ids: ruleIdsVec(ruleIds), signature_payload: xdr.ScVal.scvBytes(Buffer.from(payload)) });
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(account).toScAddress(), functionName: '__check_auth', args: [preimage] }),
    ),
    subInvocations: [],
  });
}

function randomNonce(): bigint {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return BigInt.asIntN(64, b.reduce((n, x) => (n << 8n) | BigInt(x), 0n));
}

/**
 * Signs an organization's entry as a member: `entry` names `member.account`
 * (the officer's personal account) as a delegated signer, and the returned
 * `delegate` entry, signed with the officer's passkey, approves it. Both go
 * to the relayer. Every context is signed under the owner rule, where the
 * team policy lives. If `entry` already carries signatures (another person's
 * approval), they are kept: it must then already have this expiry.
 */
export async function signAsMember(
  entry: xdr.SorobanAuthorizationEntry,
  member: PasskeySigner,
  getAssertion: (challenge: Uint8Array) => Promise<Assertion>,
  validUntilLedger: number,
  networkPassphrase: string,
): Promise<{ entry: xdr.SorobanAuthorizationEntry; delegate: xdr.SorobanAuthorizationEntry }> {
  const creds = addressCredentials(entry.credentials);
  if (!creds) throw new Error('this entry is not for an account');
  const account = Address.fromScAddress(creds.address).toString();
  const ruleIds = contextContracts(entry.rootInvocation).map(() => OWNER_RULE);
  const before = creds.signature;
  let delegate: xdr.SorobanAuthorizationEntry | undefined;
  const signed = await authorizeEntry(
    entry,
    async (_preimage, payload) => {
      const unsigned = new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
          new xdr.SorobanAddressCredentials({
            address: new Address(member.account).toScAddress(),
            nonce: randomNonce(),
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          }),
        ),
        rootInvocation: delegateInvocation(account, payload, ruleIds),
      });
      delegate = await signWithPasskey(unsigned, member, getAssertion, validUntilLedger, networkPassphrase);
      const mine = authPayloadOf([[delegatedSigner(member.account), xdr.ScVal.scvBytes(Buffer.alloc(0))]], ruleIds);
      return { signatureScVal: before.type === 'scvMap' ? mergePayloads(before, mine) : mine };
    },
    validUntilLedger,
    networkPassphrase,
    account,
  );
  return { entry: signed, delegate: delegate! };
}

// ------------------------------------------------------------ merging approvals

function authPayloadOf(signers: [xdr.ScVal, xdr.ScVal][], ruleIds: number[]): xdr.ScVal {
  return struct({
    context_rule_ids: ruleIdsVec(ruleIds),
    signers: xdr.ScVal.scvMap(signers.sort(([a], [b]) => compareScVal(a, b)).map(([key, val]) => new xdr.ScMapEntry({ key, val }))),
  });
}

function fieldsOf(payload: xdr.ScVal): { signers: [xdr.ScVal, xdr.ScVal][]; ruleIds: number[] } {
  const m = payload.type === 'scvMap' ? (payload.map ?? []) : [];
  const get = (k: string) => m.find((e) => e.key.type === 'scvSymbol' && e.key.sym.toString() === k)?.val;
  const s = get('signers');
  const ids = get('context_rule_ids');
  return {
    signers: s?.type === 'scvMap' ? (s.map ?? []).map((e) => [e.key, e.val]) : [],
    ruleIds: ids?.type === 'scvVec' ? (ids.vec ?? []).map((v) => Number(scValToNative(v))) : [],
  };
}

function mergePayloads(a: xdr.ScVal, b: xdr.ScVal): xdr.ScVal {
  const x = fieldsOf(a);
  const y = fieldsOf(b);
  if (JSON.stringify(x.ruleIds) !== JSON.stringify(y.ruleIds)) throw new Error('the two approvals chose different rules');
  const all = new Map<string, [xdr.ScVal, xdr.ScVal]>();
  for (const [k, v] of [...x.signers, ...y.signers]) all.set(Buffer.from(k.toXDR()).toString('base64'), [k, v]);
  return authPayloadOf([...all.values()], x.ruleIds);
}

/**
 * Puts two signed copies of the same entry together: the same call, nonce
 * and expiry, each signed by different people.
 */
export function mergeSigned(a: xdr.SorobanAuthorizationEntry, b: xdr.SorobanAuthorizationEntry): xdr.SorobanAuthorizationEntry {
  const ca = addressCredentials(a.credentials);
  const cb = addressCredentials(b.credentials);
  if (!ca || !cb) throw new Error('these entries are not for an account');
  const same =
    a.credentials.type === b.credentials.type &&
    Buffer.from(ca.address.toXDR()).equals(Buffer.from(cb.address.toXDR())) &&
    ca.nonce === cb.nonce &&
    ca.signatureExpirationLedger === cb.signatureExpirationLedger &&
    Buffer.from(a.rootInvocation.toXDR()).equals(Buffer.from(b.rootInvocation.toXDR()));
  if (!same) throw new Error('these approvals are for different calls');
  const merged = new xdr.SorobanAddressCredentials({
    address: ca.address,
    nonce: ca.nonce,
    signatureExpirationLedger: ca.signatureExpirationLedger,
    signature: ca.signature.type !== 'scvMap' ? cb.signature : cb.signature.type !== 'scvMap' ? ca.signature : mergePayloads(ca.signature, cb.signature),
  });
  const credentials =
    a.credentials.type === 'sorobanCredentialsAddress'
      ? xdr.SorobanCredentials.sorobanCredentialsAddress(merged)
      : xdr.SorobanCredentials.sorobanCredentialsAddressV2(merged);
  return new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: a.rootInvocation });
}

/**
 * The host's ordering of the values used as signer keys (vectors of a symbol,
 * addresses and bytes): a map's keys must be in this order.
 */
export function compareScVal(a: xdr.ScVal, b: xdr.ScVal): number {
  const bytesCmp = (x: Uint8Array, y: Uint8Array) => {
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x.length - y.length;
  };
  if (a.type !== b.type) return Buffer.from(a.toXDR()).readUInt32BE(0) - Buffer.from(b.toXDR()).readUInt32BE(0);
  switch (a.type) {
    case 'scvVec': {
      const x = a.vec ?? [];
      const y = (b as typeof a).vec ?? [];
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const c = compareScVal(x[i], y[i]);
        if (c) return c;
      }
      return x.length - y.length;
    }
    case 'scvSymbol':
      return bytesCmp(Buffer.from(a.sym.toString()), Buffer.from((b as typeof a).sym.toString()));
    case 'scvBytes':
      return bytesCmp(a.bytes.value, (b as typeof a).bytes.value);
    case 'scvAddress': {
      // The address kind first (account, then contract), then its bytes.
      const x = Buffer.from(a.address.toXDR());
      const y = Buffer.from((b as typeof a).address.toXDR());
      return bytesCmp(x, y);
    }
    default:
      return bytesCmp(Buffer.from(a.toXDR()), Buffer.from(b.toXDR()));
  }
}
