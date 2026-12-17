/**
 * What a contract's refusal means to the person who was refused. The codes are
 * fixed by the contracts in `contracts/` and the OpenZeppelin 0.8 libraries
 * they use; each contract has its own range, so a code alone is enough.
 */
const CODES: Record<number, string> = {
  // policy and token
  100: 'That country code is not valid.',
  101: 'This account is not verified.',
  200: 'The custodians’ key is not ready yet. Private payments start once the council is complete.',
  202: 'This is more than the monthly limit allows. Verify to remove the limit, or wait for next month.',
  203: 'This account cannot let another account spend for it.',
  // warrant register
  300: 'That seat does not exist.',
  301: 'This cannot be done at the council’s current stage.',
  302: 'A custodian has not accepted its seat yet.',
  304: 'The custodians’ key shares do not fit together. Nothing changed.',
  305: 'At least two of the three custodians must be independent of the operator.',
  307: 'Only a custodian with a seat can do this.',
  308: 'Only the operator can do this.',
  309: 'That proposal does not exist.',
  310: 'This proposal has already been decided or withdrawn.',
  311: 'Your organization has already voted on this.',
  312: 'The waiting period is not over yet.',
  313: 'That country code is not valid.',
  314: 'One of these rules is outside what is allowed.',
  315: 'That rule set does not exist.',
  316: 'This authority is already approved.',
  317: 'This authority is not on the approved list.',
  318: 'That custodian already has a seat.',
  319: 'Only the organization that was offered this seat can accept it.',
  320: 'That warrant does not exist.',
  321: 'This warrant has already been decided.',
  322: 'This warrant has run out. A new one has to be filed.',
  323: 'This warrant did not use delayed notice.',
  324: 'The holder has already been told about this warrant.',
  325: 'The order or its details do not match what was filed.',
  326: 'Only the authority that filed this warrant can do this.',
  // passkey accounts
  500: 'The passkey signature was not accepted. Try again.',
  600: 'This passkey cannot be used for an account.',
  3000: 'Your signing access to this account has been removed.',
  3002: 'Your signing access does not cover this.',
  3003: 'The passkey signature was not accepted. Try again.',
  3007: 'That person already has signing access.',
  3016: 'This passkey does not have signing access to the account.',
  3117: 'Your device did not confirm it was you. Use your fingerprint, face or PIN, and try again.',
  // private payments
  3500: 'Private payments are already turned on for this account.',
  3501: 'One of the accounts has not turned on private payments yet.',
  3506: 'The private payment could not be checked, usually because the balance changed while it was being prepared. Nothing was sent. Try again.',
  3601: 'One of these accounts is blocked, so the payment was refused.',
  3602: 'One of these accounts is blocked, so the payment was refused.',
};

export const contractMessage = (code?: number): string | undefined => (code === undefined ? undefined : CODES[code]);
