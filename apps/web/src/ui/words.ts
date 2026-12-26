/**
 * Every explanation in the app, in one place: the words explained in place,
 * the notes shown before a first important action, the questions in Help and
 * the short tours.
 */
import type { FirstKey, TermKey } from './explain';
import type { Tiers } from '../lib/limits';

/** key -> [the words, what they mean] */
export const GLOSSARY: Record<TermKey, [string, string]> = {
  private: ['private balance', 'USDC whose amount is encrypted. You see it after using your passkey. The public cannot, and neither can Warrant Desk.'],
  arrived: ['just arrived', 'Payments people sent you. They are already yours. Adding them to your balance takes one passkey confirmation, and then you can spend them.'],
  public: ['public money', 'USDC that reached your account in the open. Anyone can see this amount on Stellar until it moves into your private balance.'],
  usdc: ['USDC', 'A digital dollar issued by Circle. One USDC is meant to be worth one US dollar.'],
  test: ['test USDC', 'Play money for trying things out. It has no value and cannot be cashed in.'],
  passkey: ['passkey', 'The fingerprint, face or screen lock you already use on your device. It replaces a password and signs each payment or decision.'],
  address: ['account address', 'A long code that identifies an account on Stellar, like an account number. It is public and safe to share.'],
  warrant: ['warrant', 'A formal request by an approved authority to read one account’s records for one fixed period.'],
  custodian: ['custodian', 'One of three organizations that each hold part of the key. Two must approve before any record can be opened.'],
  council: ['council', 'The three custodians together. They decide warrants and changes to the rules.'],
  disclosure: ['opening records', 'After two approvals, two custodians each supply part of what is needed to read the records. Only the officer who filed can open them.'],
  dkey: ['disclosure key', 'The key that can open payment amounts. It exists only as three shares, one per custodian. No one ever holds all of it.'],
  share: ['key share', 'One of three parts of the disclosure key. A single share opens nothing.'],
  version: ['key version', 'Goes up by one each time the shares are refreshed or a seat changes. Custodians must all be on the same version.'],
  node: ['node', 'The computer a custodian runs. It keeps that custodian’s key share and answers approved warrants.'],
  delay: ['delayed notice', 'The account holder is not told at once. The warrant is public, but the account is hidden and a date is set for telling them.'],
  signing: ['signing access', 'Permission to act with the organization’s account using your own passkey. A role alone does not give it.'],
  wait: ['waiting period', 'A public pause between a vote passing and the change taking effect, so people can see it coming.'],
  approved: ['approved authority', 'An authority the custodians have voted to let file warrants. Also called accreditation.'],
  print: ['document fingerprint', 'A short code worked out from a file. If even one character of the file changes, the code changes. The file cannot be worked out from it.'],
  rules: ['rule set', 'The limits a country’s authorities must follow: how long a period they can ask for, whether notice can be delayed, and how long an approval lasts.'],
  blocked: ['blocked account', 'An account that cannot send, receive or withdraw. Every block and its reason is public.'],
  refresh: ['refreshing shares', 'Replaces all three key shares with new ones, so an old stolen share becomes useless. Balances and the disclosure key stay the same.'],
  stellar: ['Stellar', 'The public payment network Warrant Desk runs on. Anyone can check its records.'],
  upkeep: ['network rent', 'Stellar charges a small fee to keep records available. Warrant Desk pays it automatically.'],
};

export interface FirstNote { title: string; body: string; undo: string; need: string; next: string }

/** Shown once, before a person first presses a button with consequences. */
export const FIRST: Record<FirstKey, FirstNote> = {
  send: { title: 'Your first private payment', body: 'The amount is hidden from everyone but you and the person you pay. Both account addresses are public.', undo: 'No. Only the person who receives it can send it back.', need: 'Their account address, and money available to send.', next: 'You review everything, then confirm with your passkey. They get an email without the amount.' },
  withdraw: { title: 'Withdrawing makes the amount public', body: 'USDC leaves your private balance and goes to an ordinary Stellar address. Anyone can see how much.', undo: 'No.', need: 'An address that accepts USDC on Stellar.', next: 'It arrives within about a minute and counts towards your monthly limit, if you have one.' },
  merge: { title: 'Adding money to your balance', body: 'Joins payments that just arrived with the money you can send. The amount stays private.', undo: 'There is nothing to undo. The money is yours either way.', need: 'Your passkey.', next: 'You can spend it straight away.' },
  movein: { title: 'Moving public money in', body: 'USDC that arrived in the open goes into your private balance. The amount moved is public. What you do with it afterwards is not.', undo: 'Yes. You can withdraw it again.', need: 'Your passkey, twice.', next: 'You can send it privately.' },
  payroll: { title: 'Before you pay everyone', body: 'Each line is a separate private payment. Your device asks for your passkey once per person.', undo: 'No. Payments already marked Paid cannot be called back. You can stop before the next one.', need: 'Enough money for the whole list.', next: 'Each person gets an email without the amount. You can save the results.' },
  signing: { title: 'Giving someone signing access', body: 'Their own passkey can then act for your organization. For a business that means seeing the balance and paying.', undo: 'Partly. You can stop them acting at any time, but someone who could read a balance may still be able to.', need: 'They must have set up their passkey first.', next: 'It works as soon as you confirm.' },
  orgacct: { title: 'You will be the account’s first signer', body: 'Your passkey creates the account. Only you can then give or remove signing access.', undo: 'No. This cannot be handed to someone else later.', need: 'Agreement on who this person should be.', next: 'You can invite others and choose who signs.' },
  file: { title: 'Filing is public and permanent', body: 'The warrant appears on the public record straight away, under your authority’s name.', undo: 'You can withdraw it before a decision, but the record stays.', need: 'The signed legal document, and the same passkey later to open the records.', next: 'The document is sent to the custodians, encrypted, and they are emailed. Two must approve.' },
  open: { title: 'Opening records', body: 'Two custodians each send part of what is needed, and your browser puts it together. The public record will show that the records were opened.', undo: 'No. Once opened, it stays on record that they were.', need: 'The passkey that filed the warrant.', next: 'You see the payments for that period and can save them.' },
  vote: { title: 'Your vote is final', body: 'It is published under your organization’s name with your note.', undo: 'No. A vote cannot be changed.', need: 'Your own check of what is being asked.', next: 'Two approvals pass it. Two refusals end it.' },
  kyb: { title: 'Verifying a business', body: 'Records on Stellar that this business is verified and removes its monthly limit. Only authorities in its country can then file warrants about it.', undo: 'Its legal name is locked afterwards.', need: 'A check against the official register.', next: 'The owner gets an email.' },
  kyc: { title: 'Verifying a person', body: 'Records on Stellar that this person is verified in the country of their document, and removes their monthly limit. Only authorities in that country can then file warrants about them.', undo: 'Their legal name is locked afterwards.', need: 'Seeing their passport or ID card yourself, for example on a video call.', next: 'They get an email.' },
  propose: { title: 'Proposing a change', body: 'Opens a public vote. Nothing changes until custodians approve.', undo: 'Yes. You can withdraw it before it takes effect.', need: 'Nothing else.', next: 'Custodians are emailed. Some changes also have a public waiting period.' },
  apply: { title: 'Applying a passed change', body: 'Custodians approved it and the wait is over. This is the moment it takes effect.', undo: 'Only with a new proposal and a new vote.', need: 'The waiting period must be over.', next: 'Custodians are emailed.' },
  block: { title: 'This affects someone right away', body: 'A blocked account cannot send, receive or withdraw. A suspended authority cannot file or open records.', undo: 'An account can be unblocked. A suspended authority needs a new vote by the custodians.', need: 'A reason you can publish.', next: 'The reason goes on the public record.' },
};

export const helpQuestions = (t: Tiers): [string, string][] => [
  ['What if I lose my passkey?', 'If your passkey is saved to your phone or computer account, it comes back when you sign in on a new device. If it lives on one device only and you lose that device, you cannot open this account again. There is no recovery by Warrant Desk.'],
  ['Who can see my payments?', 'The amount is visible to you and the person you pay. The two account addresses are public. An authority can read amounts only for an approved warrant and only for its period. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount.'],
  ['Can Warrant Desk open my account?', 'No. It cannot see a balance, approve a warrant or move your money. It can block an account, and every block is public with its reason.'],
  ['Who can open documents I add?', 'Only the people they are for, and you. A signed order is for the custodians, a business’s papers are for the Warrant Desk staff who check them, and an authority’s papers are for staff and the custodians. Each file is encrypted on your device with its name. Warrant Desk stores it but holds no key to it.'],
  ['Why does moving money in or out have a limit?', `Amounts are public at the point where money enters or leaves your private balance. Until you verify, ${t.open ? `${t.open} USDC can move each way in a month` : 'there is a monthly limit each way'}. Once you or your business are verified, ${t.verified ? `it is ${t.verified} USDC` : 'there is no limit'}. Private payments are never counted.`],
];

/** A step points at `[data-tour=…]`, or is skipped when that is not on the page. */
export type TourStep = [target: string, title: string, body: string];

export const TOURS: Record<string, TourStep[]> = {
  'personal-new': [
    ['setup', 'Start here', 'This list is all there is to set up. It goes away when you finish.'],
    ['nav-home', 'Your money lives here', 'Once payments are on, Home shows what you can send and who has paid you. Only you can see the amounts.'],
    ['nav-access', 'Who has asked', 'If an authority asks to see your payments, you find it here. You also get an email.'],
    ['help', 'Stuck on a word?', 'Help explains every term and can run this tour again.'],
  ],
  personal: [
    ['balance', 'One number to trust', 'This is what you can send now. Anything not ready yet is listed beside it.'],
    ['arrived', 'Money that just arrived', 'It is yours already. Add it to your balance before you spend it.'],
    ['activity', 'Your activity', 'Only you can see these amounts. Deposits and withdrawals are marked, because those amounts are public.'],
    ['nav-access', 'Who has asked', 'If an authority asks to see your payments, you read what they want here and where it stands.'],
    ['help', 'Stuck on a word?', 'Help explains every term and can run this tour again.'],
  ],
  business: [
    ['ws', 'Two accounts, one sign-in', 'Switch between your own account and this business. Their money never mixes.'],
    ['setup', 'What is left to do', 'Each line says who does it. Once Warrant Desk checks the business details, the monthly limit goes.'],
    ['balance', 'What the business can send', 'People without signing access see this page but not the amounts.'],
    ['nav-payroll', 'Payroll', 'Upload one list and pay everyone. Each person sees only their own amount.'],
    ['nav-organization', 'Your people', 'Invite colleagues here, then choose who can sign payments.'],
  ],
  authority: [
    ['urgent', 'Deadlines come first', 'An approval runs out. If you do not open the records in time, you have to file again.'],
    ['file', 'File a warrant', 'Five short steps. Nothing is public until you confirm the last one.'],
    ['nav-organization', 'Your approval and colleagues', 'See what you may ask for, and give other officers signing access.'],
    ['nav-public', 'Everything you file is here too', 'The public record shows your warrants to anyone, including refusals.'],
  ],
  custodian: [
    ['queue', 'What needs you', 'Warrants waiting for your decision. The marks show how many custodians have approved.'],
    ['nav-council', 'Changes to the rules', 'You also vote on new authorities, rule changes and seats.'],
    ['nav-node', 'Your node', 'It must stay online. If it stops, this page says what to do.'],
  ],
  operator: [
    ['queues', 'Your work', 'Only things that staff can act on are in this list.'],
    ['others', 'Not yours to decide', 'Custodians decide these. They are here so you know what is moving.'],
    ['tab-system', 'Is everything running?', 'System health says what stops working for users when a service is off.'],
    ['nav-organizations', 'Add an organization', 'Adding one sends its owner an invitation and shows you what follows.'],
    ['nav-enforcement', 'Handle with care', 'Blocking an account takes effect at once and the reason is public.'],
  ],
};
