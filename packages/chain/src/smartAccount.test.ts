import { Address, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { contextContracts, scopedRules, verifierForKey } from './smartAccount.js';

const TOKEN = 'CD32XH2IJTPH6FLY4ORDYVV7BXJWP3VTF5UHZZETP2WSCJSFM6LFEB6M';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const REGISTRY = 'CDRJE6PMGCYSU2RUZYGRWMFRXXOMZ75YGESTSWAOOGVSXCMPON7FPTHI';

const call = (contract: string, fn: string, subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: [] }),
    ),
    subInvocations: subs,
  });

describe('officer rules', () => {
  it('lists the contract of every context, the invocation first, then sub-invocations depth first', () => {
    const deposit = call(TOKEN, 'deposit', [call(USDC, 'transfer')]);
    expect(contextContracts(deposit)).toEqual([TOKEN, USDC]);
  });

  it('signs with the verifier stored beside the passkey, including one from an earlier deployment', () => {
    const key = Uint8Array.from([4, 1, 2, 3]);
    const other = Uint8Array.from([4, 9, 9, 9]);
    const rules = [
      { signers: [{ tag: 'External', values: ['COLDVERIFIER', other] }] },
      { signers: [['External', 'CCEB2Q67VXNWRCB3PX6J7D3SL36TU4NMZIGFZUJDYDPBS2WSYZNHYHAI', key]] },
    ];
    expect(verifierForKey(rules, key)).toBe('CCEB2Q67VXNWRCB3PX6J7D3SL36TU4NMZIGFZUJDYDPBS2WSYZNHYHAI');
    expect(() => verifierForKey(rules, Uint8Array.from([4, 1, 2]))).toThrow(/not a signer/);
  });

  it('picks the officer rule for each contract and refuses contracts outside their access', () => {
    const rules = scopedRules({ [TOKEN]: 4, [USDC]: 5 });
    expect(contextContracts(call(TOKEN, 'deposit', [call(USDC, 'transfer')])).map(rules)).toEqual([4, 5]);
    expect(() => rules(REGISTRY)).toThrow(/does not cover/);
  });
});
