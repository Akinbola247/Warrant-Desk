/**
 * Passkey accounts: addresses, and turning a WebAuthn assertion into the
 * `AuthPayload` an OpenZeppelin smart account checks in `__check_auth`.
 *
 * Signing one Soroban authorization entry:
 *  1. the host's signature payload for the entry (the SDK builds it, for
 *     both classic and address-bound credentials);
 *  2. `authDigest(account, payload, ruleIds)`: what the passkey signs,
 *     `sha256(xdr(AuthDigestPreimage))`, with one rule id per context in the
 *     entry's invocation tree (`contextCount`);
 *  3. WebAuthn with the digest as the challenge, user verification required;
 *  4. `authPayload(...)` becomes the entry's signature.
 * `signWithPasskey` does all four.
 */
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Address, StrKey, authorizeEntry, hash, xdr } from '@stellar/stellar-sdk';

/** The owner rule every account is created with. */
export const OWNER_RULE = 0;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
/** A `#[contracttype]` struct: a map keyed by field name, sorted. */
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );

/** Key data the account stores: 65-byte uncompressed P-256 key, then the credential id. */
export function passkeyKeyData(publicKey: Uint8Array, credentialId: Uint8Array): Uint8Array {
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error('expected an uncompressed P-256 public key');
  const out = new Uint8Array(65 + credentialId.length);
  out.set(publicKey);
  out.set(credentialId, 65);
  return out;
}

/** Salt for a person's own account; organization accounts use `sha256(org id)`. */
export const PERSONAL_SALT = new Uint8Array(32);

/** The address the factory deploys `(salt, key)` to, computed without the network. */
export function accountAddress(factory: string, networkPassphrase: string, salt: Uint8Array, keyData: Uint8Array): string {
  const deploySalt = sha256(new Uint8Array([...salt, ...keyData]));
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(networkPassphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(factory).toScAddress(), salt: Buffer.from(deploySalt) }),
      ),
    }),
  );
  return StrKey.encodeContract(Buffer.from(hash(preimage.toXdr())));
}

/** Contexts `__check_auth` receives for an entry: the invocation and every sub-invocation. */
export function contextCount(inv: xdr.SorobanAuthorizedInvocation): number {
  return 1 + inv.subInvocations.reduce((n, s) => n + contextCount(s), 0);
}

/**
 * The contract each context of an entry calls, in the order `__check_auth`
 * receives them (the invocation, then its sub-invocations depth first); null
 * for a context that creates a contract.
 */
export function contextContracts(inv: xdr.SorobanAuthorizedInvocation): (string | null)[] {
  const fn = inv.function;
  const here = fn.type === 'sorobanAuthorizedFunctionTypeContractFn' ? Address.fromScAddress(fn.contractFn.contractAddress).toString() : null;
  return [here, ...inv.subInvocations.flatMap((s) => contextContracts(s))];
}

/** `sha256(xdr(AuthDigestPreimage { account, signature_payload, context_rule_ids }))`. */
export function authDigest(account: string, payload: Uint8Array, ruleIds: number[]): Uint8Array {
  const v = struct({
    account: new Address(account).toScVal(),
    context_rule_ids: xdr.ScVal.scvVec(ruleIds.map((r) => xdr.ScVal.scvU32(r))),
    signature_payload: bytes(payload),
  });
  return sha256(v.toXdr());
}

/** WebAuthn gives DER; the verifier wants `r || s` with low S. */
export function compactLowS(der: Uint8Array): Uint8Array {
  const sig = p256.Signature.fromBytes(der, 'der');
  const n = p256.Point.CURVE().n;
  const s = sig.s > n / 2n ? n - sig.s : sig.s;
  return new p256.Signature(sig.r, s).toBytes('compact');
}

export interface Assertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** DER, as `AuthenticatorAssertionResponse.signature`. */
  signature: Uint8Array;
}

export interface PasskeySigner {
  /** The smart account the entry authorizes. */
  account: string;
  verifier: string;
  keyData: Uint8Array;
}

/** The `AuthPayload` for one passkey signer. */
export function authPayload(signer: PasskeySigner, assertion: Assertion, ruleIds: number[]): xdr.ScVal {
  const sigData = struct({
    authenticator_data: bytes(assertion.authenticatorData),
    client_data: bytes(assertion.clientDataJSON),
    signature: bytes(compactLowS(assertion.signature)),
  });
  const signerKey = xdr.ScVal.scvVec([sym('External'), new Address(signer.verifier).toScVal(), bytes(signer.keyData)]);
  return struct({
    context_rule_ids: xdr.ScVal.scvVec(ruleIds.map((r) => xdr.ScVal.scvU32(r))),
    signers: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signerKey, val: bytes(sigData.toXdr()) })]),
  });
}

/**
 * Which context rule a signature uses for a context calling `contract`. The
 * account's creator signs everything under the owner rule; an officer added
 * later holds rules scoped to the contracts they may call.
 */
export type RuleChooser = (contract: string | null) => number;

/** Rules for an officer: `rules[contract]`, and a clear error for anything else. */
export function scopedRules(rules: Record<string, number>): RuleChooser {
  return (contract) => {
    const id = contract ? rules[contract] : undefined;
    if (id === undefined) throw new Error(`your access to this account does not cover calls to ${contract ?? 'contract creation'}`);
    return id;
  };
}

/**
 * Signs one authorization entry with a passkey, under the owner rule unless
 * `ruleFor` says otherwise. `getAssertion` runs WebAuthn with the given
 * challenge (in the browser, `navigator.credentials.get` with user
 * verification required).
 */
export async function signWithPasskey(
  entry: xdr.SorobanAuthorizationEntry,
  signer: PasskeySigner,
  getAssertion: (challenge: Uint8Array) => Promise<Assertion>,
  validUntilLedger: number,
  networkPassphrase: string,
  ruleFor: RuleChooser = () => OWNER_RULE,
): Promise<xdr.SorobanAuthorizationEntry> {
  const ruleIds = contextContracts(entry.rootInvocation).map(ruleFor);
  return authorizeEntry(
    entry,
    async (_preimage, payload) => {
      const assertion = await getAssertion(authDigest(signer.account, payload, ruleIds));
      return { signatureScVal: authPayload(signer, assertion, ruleIds) };
    },
    validUntilLedger,
    networkPassphrase,
    signer.account,
  );
}
