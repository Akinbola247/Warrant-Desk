import { Address, Keypair, MuxedAccount, hash, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { type AnchorToml, addressCredentials, checkChallenge, decodeEntries, encodeEntries, parseTomlStrings, stroopsOf, tokenClaims, withdrawDestination } from './anchor.js';

const PASS = 'Test SDF Network ; September 2015';
const ACCOUNT = 'CCSNEYP5GBJ4QDEFTN65CPW52BJPTNQZGJM7ZCMBCFOYWTTLAF4PYOGM';
const WEB_AUTH = 'CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX';
const server = Keypair.random();
const toml: AnchorToml = {
  signingKey: server.publicKey(),
  webAuthEndpoint: 'https://testanchor.stellar.org/sep45/auth',
  webAuthContract: WEB_AUTH,
  transferServer: 'https://testanchor.stellar.org/sep24',
};

const str = (s: string) => xdr.ScVal.scvString(s);
function invocation(args: Record<string, string>, contract = WEB_AUTH, fn = 'web_auth_verify', subs: xdr.SorobanAuthorizedInvocation[] = []) {
  const map = xdr.ScVal.scvMap(Object.keys(args).sort().map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: str(args[k]) })));
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: [map] }),
    ),
    subInvocations: subs,
  });
}

function entry(who: string, inv: xdr.SorobanAuthorizedInvocation, signer?: Keypair) {
  const nonce = xdr.Int64.fromString('42');
  const exp = 1000;
  let signature: xdr.ScVal = xdr.ScVal.scvVoid();
  if (signer) {
    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({ networkId: hash(Buffer.from(PASS)), nonce, signatureExpirationLedger: exp, invocation: inv }),
    );
    const sig = signer.sign(Buffer.from(hash(Buffer.from(preimage.toXDR()))));
    signature = xdr.ScVal.scvVec([
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('public_key'), val: xdr.ScVal.scvBytes(signer.rawPublicKey()) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('signature'), val: xdr.ScVal.scvBytes(sig) }),
      ]),
    ]);
  }
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({ address: new Address(who).toScAddress(), nonce, signatureExpirationLedger: exp, signature }),
    ),
    rootInvocation: inv,
  });
}

const goodArgs = {
  account: ACCOUNT,
  home_domain: 'testanchor.stellar.org',
  web_auth_domain: 'testanchor.stellar.org',
  web_auth_domain_account: server.publicKey(),
  nonce: 'b5c1',
};
const opts = { account: ACCOUNT, homeDomain: 'testanchor.stellar.org', toml, networkPassphrase: PASS };
const challenge = (args = goodArgs, serverSigner: Keypair = server) => [entry(ACCOUNT, invocation(args)), entry(server.publicKey(), invocation(args), serverSigner)];

describe('SEP-45 challenge', () => {
  it('encodes and decodes the entry array the anchor sends', () => {
    const entries = challenge();
    const b64 = encodeEntries(entries);
    expect(Buffer.from(b64, 'base64').readUInt32BE(0)).toBe(2);
    expect(encodeEntries(decodeEntries(b64))).toBe(b64);
  });

  it('accepts a well-formed challenge and returns the account’s entry', () => {
    const mine = checkChallenge(challenge(), opts);
    expect(Address.fromScAddress(addressCredentials(mine.credentials)!.address).toString()).toBe(ACCOUNT);
  });

  it('refuses a challenge the anchor did not sign', () => {
    expect(() => checkChallenge(challenge(goodArgs, Keypair.random()), opts)).toThrow(/not signed by the anchor/);
  });

  it('refuses a challenge for another account, anchor or contract', () => {
    expect(() => checkChallenge(challenge({ ...goodArgs, account: 'CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX' }), opts)).toThrow(/another account/);
    expect(() => checkChallenge(challenge({ ...goodArgs, home_domain: 'evil.example' }), opts)).toThrow(/another anchor/);
    const wrong = [entry(ACCOUNT, invocation(goodArgs, ACCOUNT)), entry(server.publicKey(), invocation(goodArgs, ACCOUNT), server)];
    expect(() => checkChallenge(wrong, opts)).toThrow(/wrong contract/);
  });

  it('refuses a challenge that would authorize anything else', () => {
    const sneaky = invocation(goodArgs, WEB_AUTH, 'web_auth_verify', [invocation(goodArgs, ACCOUNT, 'transfer')]);
    expect(() => checkChallenge([entry(ACCOUNT, sneaky), entry(server.publicKey(), invocation(goodArgs), server)], opts)).toThrow(/other calls/);
    expect(() => checkChallenge([entry(ACCOUNT, invocation(goodArgs, WEB_AUTH, 'transfer'))], opts)).toThrow(/wrong function/);
  });

  it('refuses entries that disagree', () => {
    const mixed = [entry(ACCOUNT, invocation({ ...goodArgs, nonce: 'other' })), entry(server.publicKey(), invocation(goodArgs), server)];
    expect(() => checkChallenge(mixed, opts)).toThrow(/disagree/);
  });
});

describe('SEP-1 and SEP-24 helpers', () => {
  it('reads the top-level strings of a stellar.toml', () => {
    const t = parseTomlStrings('VERSION = "0.1.0"\nSIGNING_KEY="GABC" # key\nWEB_AUTH_CONTRACT_ID = "CD3"\n\n[[CURRENCIES]]\ncode = "USDC"\nSIGNING_KEY = "later"\n');
    expect(t).toEqual({ VERSION: '0.1.0', SIGNING_KEY: 'GABC', WEB_AUTH_CONTRACT_ID: 'CD3' });
  });

  it('sends a withdrawal to the anchor’s account muxed with the memo id', () => {
    const base = 'GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF';
    const to = withdrawDestination({ withdraw_anchor_account: base, withdraw_memo: '2664738246297780745', withdraw_memo_type: 'id' });
    expect(to).toBe('MBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BWJH3BVIQ36QCBH7GC');
    expect(MuxedAccount.fromAddress(to, '0').id()).toBe('2664738246297780745');
    expect(withdrawDestination({ withdraw_anchor_account: base })).toBe(base);
    expect(() => withdrawDestination({ withdraw_anchor_account: base, withdraw_memo: 'hello', withdraw_memo_type: 'text' })).toThrow(/memo/);
    expect(() => withdrawDestination({ withdraw_anchor_account: null })).toThrow(/not said where/);
  });

  it('turns the anchor’s amounts into stroops', () => {
    expect(stroopsOf('2')).toBe(20_000_000n);
    expect(stroopsOf('2.0000000')).toBe(20_000_000n);
    expect(stroopsOf('4.5')).toBe(45_000_000n);
    expect(() => stroopsOf('1e3')).toThrow();
  });

  it('reads the account and expiry from the anchor’s token', () => {
    const b = Buffer.from(JSON.stringify({ sub: ACCOUNT, exp: 1797764118 })).toString('base64url');
    expect(tokenClaims(`x.${b}.y`)).toEqual({ sub: ACCOUNT, exp: 1797764118 });
  });
});
