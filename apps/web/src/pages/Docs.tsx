/** The guide: how to do each thing, who can see what, and how to check it. */
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { MAX_MB } from '../lib/documents';
import { bankAnchor } from '../lib/anchor';
import { chain } from '../lib/client';
import { plural } from '../lib/format';
import { useTiers } from '../lib/limits';
import { useCouncil } from '../lib/queries';
import { Icon, Lnk, Note, Table, explorerContract } from '../ui/kit';
import { SiteFooter, SiteHeader } from '../ui/shell';
import { GLOSSARY } from '../ui/words';

// Every statement here matches what the app, the contracts and the custodians' nodes do.
// Figures that can change are read from the network.

interface Chapter { id: string; title: string; body: ReactNode }

const Steps = ({ items }: { items: [ReactNode, ReactNode?][] }) => (
  <ol className="gsteps">{items.map(([t, d], i) => <li key={i}><b>{t}</b>{d && <span>{d}</span>}</li>)}</ol>
);
const List = ({ items }: { items: ReactNode[] }) => <ul className="dots-l">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
const wait = (s?: number) => (s === undefined ? 'a public waiting period' : s ? `a public wait of ${plural(Math.round(s / 86_400), 'day')}` : 'no waiting period on this network');

const CONTRACTS: [string, 'registry' | 'token' | 'policy' | 'usdc', string][] = [
  ['Registry', 'registry', 'Custodians, rules, authorities, warrants and votes'],
  ['Token', 'token', 'Private balances and payments'],
  ['Policy', 'policy', 'Verified accounts, monthly limits and blocked accounts'],
  ['USDC', 'usdc', 'The public USDC that private balances are made from'],
];

const PUBLIC_DATA: [string, string][] = [
  ['/api/public/warrants', 'Every warrant, with its votes and whether records were opened'],
  ['/api/public/council', 'Who holds each custodian seat, and the waiting periods'],
  ['/api/public/requesters', 'Authorities approved to file, or suspended'],
  ['/api/public/proposals', 'Every proposed change and how custodians voted'],
  ['/api/public/rules', 'The limits for each country'],
  ['/api/public/refusals', 'Filings and requests that were turned away'],
  ['/api/public/deny-list', 'Blocked accounts and the reasons'],
  ['/api/public/log', 'All events, newest first'],
];

export default function Docs() {
  const tiers = useTiers();
  const delays = useCouncil().data?.delays;
  const { hash } = useLocation();
  const [here, setHere] = useState('start');
  const test = chain.network === 'testnet';

  const chapters: Chapter[] = [
    { id: 'start', title: 'What Warrant Desk is', body: (
      <>
        <p>Warrant Desk lets you hold and send USDC without showing the world how much. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount. If an authority wants to see an account’s payments, it has to ask in public, and two of three custodians have to agree. On the hosted site the team runs the three custodian nodes.</p>
        {test && <Note tone="info" title="This is a test network">Money here is test money. It has no value and cannot be cashed in.</Note>}
        <h3>Who takes part</h3>
        <Table cols={['Who', 'What they do', 'What they cannot do']} rows={[
          { key: 'p', cells: [<b>People and businesses</b>, 'Hold money and pay each other privately', 'Hide which two accounts made a payment'] },
          { key: 'a', cells: [<b>Authorities</b>, 'File warrants about accounts verified in their own country, or not verified at all', 'See anything before two custodians approve'] },
          { key: 'c', cells: [<b>Custodians</b>, 'Vote on warrants and on changes to the rules. Each holds one of three key shares', 'Open any record alone'] },
          { key: 'w', cells: [<b>Warrant Desk</b>, 'Runs the service, checks identities and pays network fees', 'Read balances, approve warrants or move anyone’s money'] },
        ]} />
      </>
    ) },
    { id: 'sign-in', title: 'Your account and passkey', body: (
      <>
        <Steps items={[
          ['Choose Create account', 'Enter your name and email, then the 6-digit code we email you.'],
          ['Create your passkey', 'Your device asks for your fingerprint, face or screen lock. There is no password.'],
          ['Wait about a minute', 'Your account is created on Stellar in the background.'],
        ]} />
        <p>Your passkey does everything: it signs you in, approves each payment, and opens your balance and documents.</p>
        <Note tone="warn" title="Warrant Desk cannot bring back a lost passkey">Keep it in your phone’s or computer’s password manager so that it follows you to a new device. If it lives on one device only and you lose that device, the account cannot be opened again.</Note>
        <p>To add an organization, choose Add an organization in the menu. A business is set up straight away, with you as its owner. An authority or a custodian applies: you attach its papers, and Warrant Desk checks them before adding it to your account. If Warrant Desk invited you, open the link in the email on the device you will use.</p>
      </>
    ) },
    { id: 'money', title: 'Money and private payments', body: (
      <>
        <Steps items={[
          ['Turn on private payments', 'On Home, choose Turn on. You do this once.'],
          ['Add money', `${test ? 'Take 10 test USDC a day, or send USDC on Stellar to the address shown.' : 'Send USDC on Stellar to the address shown, from an exchange, an employer or another wallet.'}${bankAnchor ? ' Or add it from a bank account.' : ''}`],
          ['Send', 'Enter the other person’s account address and an amount. Review it, then confirm with your passkey.'],
          ['Add what arrives to your balance', 'Money people send you is yours at once. Adding it to your balance takes one confirmation, and then you can spend it.'],
          ['Withdraw', `Send USDC out to a Stellar address that accepts it${bankAnchor ? ', or to a bank account' : ''}.`],
        ]} />
        {bankAnchor && (
          <>
            <h3>To and from a bank</h3>
            <p>Under Add money and Withdraw, <b>A bank account</b> goes through {bankAnchor.name}, a Stellar anchor: a company that swaps bank money for USDC on Stellar and back. Your passkey signs you in to it, once a day. You enter the amount and your details on the anchor’s own page, in a window it opens, so Warrant Desk does not see them.</p>
            <List items={[
              <>Money from a bank arrives as ordinary USDC, and then moves into your private balance. Your passkey confirms that.</>,
              <>To send money to a bank, fill in the anchor’s form, then confirm the payment to the anchor with your passkey. If part of it is in your private balance, it is taken out first, which takes one more confirmation.</>,
              <>The anchor shows its fee on its page. Warrant Desk pays the network fees.</>,
              <>The amounts are public, as with any money moved in or out, and they count toward your monthly limit.</>,
              <>Home lists your bank transfers and where each one stands. A transfer to a bank that is still waiting for your payment has a Send it button there.</>,
            ]} />
            {test && <p className="fine">{bankAnchor.name} is run by the Stellar Development Foundation for testing. No real bank is involved, and it sends test USDC.</p>}
          </>
        )}
        <h3>Monthly limits</h3>
        <p>{tiers.open ? `Until you verify, you can move ${tiers.open} USDC in and ${tiers.open} USDC out each month.` : 'Until you verify, there is a monthly limit on moving money in and out.'} {tiers.verified ? `Once you are verified it is ${tiers.verified} USDC each way.` : 'Once you are verified there is no limit.'} Private payments never count.</p>
        <h3>Verifying your identity</h3>
        <p>You use the Self app and a passport or ID card with a chip. We learn that you are 18 or over, that you are not on a sanctions list, and which country issued the document. We do not receive your name, document number or photo from it. Once you are verified, only approved authorities in that country can file warrants about your account. An account that is not verified has no country on record, so any approved authority can file about it. Either way, two custodians must approve before anything is shown.</p>
      </>
    ) },
    { id: 'privacy', title: 'What is private', body: (
      <>
        <Table cols={['Information', 'Who can see it']} rows={[
          { key: 1, cells: ['Your balance', 'You. For a business, the people with signing access'] },
          { key: 2, cells: ['The amount of a payment', 'You and the person you pay'] },
          { key: 3, cells: ['Which two accounts paid, and when', 'Everyone'] },
          { key: 4, cells: ['Amounts you move in or withdraw', 'Everyone'] },
          { key: 5, cells: ['Your country, once verified', 'Everyone. Your name is not published'] },
          { key: 6, cells: ['Every warrant, vote and refusal', 'Everyone'] },
        ]} />
        <p>The proofs are not yet zero-knowledge, so a proof may still leak something about a balance or an amount. Until that changes, this is a testnet system and should not hold real money.</p>
        <h3>What an approved warrant shows</h3>
        <p>The amounts of one account’s payments between the dates in the warrant, and the account’s balance after them.</p>
        <Note tone="warn" title="Paying someone who is under a warrant">When records are opened for an account that received a payment, they also show the sender’s balance right after that payment. This comes from how the private token encrypts payments.</Note>
      </>
    ) },
    { id: 'asked', title: 'If an authority asks about you', body: (
      <>
        <p>You get an email and a message in the app. <b>Record requests</b> shows who asked, for which dates, and how each custodian voted. You cannot stop a warrant from there, but you can read all of it.</p>
        <p>If Warrant Desk blocks your account, at an authority’s request or its own, you are emailed the reason. It is also on the public record. Your balance stays in the account, but nothing can move in or out until the block is lifted.</p>
        <p>Some authorities may delay telling you, for a limited time. The warrant is still public during that time, with the account hidden. <Lnk to="/public/rules">The rules for each country</Lnk> say who may do this and for how long.</p>
      </>
    ) },
    { id: 'business', title: 'For businesses', body: (
      <>
        <Steps items={[
          ['Create the business account', 'The person who does this is its first signer, and only they can let others sign. Agree on who it should be.'],
          ['Send the business details', 'Under Organization, Verification. You can attach the registration certificate. The person who sends them must have verified their own identity.'],
          ['Wait for the check', 'A person at Warrant Desk compares them with the official register and emails you.'],
          ['Invite colleagues and choose who can sign', 'A role says what someone may do. Signing access is what lets them act, with the passkey of their own Warrant Desk account. You can give it until a set date, for a contractor or a stand-in.'],
          ['Require two people, if you like', 'Under Organization, Signing. Once at least two colleagues can sign, each payment, payroll and bank withdrawal can need two people: one asks, another approves.'],
          ['Run payroll', 'Upload a CSV with address, amount and reference. Each person sees only their own amount.'],
        ]} />
        <h3>Two people for a payment</h3>
        <p>Whoever pays signs as usual, and the payment waits under Waiting for approval on the Money page. Nothing leaves the account until another colleague approves it with their own passkey. Then it is sent straight away. A payroll waits as one list, approved once, and everyone is paid in order.</p>
        <p>Before approving, the colleague sees who is paid and how much. Their own device reads this from the signed payment itself, so it cannot differ from what will be sent, and Warrant Desk never sees a private amount. The rule is kept by the account on Stellar: a payment signed by one person is refused there.</p>
        <p>Changes to who can sign also need two people then, and so does going back to one. While a payment waits, other payments from the account wait too, because each is built from the balance as it stands. A request that nobody approves expires after about a week.</p>
        <p className="fine">If you take away someone’s signing access they can no longer pay. Someone who was able to read the balance may still be able to.</p>
      </>
    ) },
    { id: 'authority', title: 'For authorities', body: (
      <>
        <h3>Getting approved</h3>
        <Steps items={[
          ['Create the authority’s account', 'An owner or admin does this.'],
          ['Add your papers', 'Under Organization, Approval to file. For example the law that set the authority up, and a letter that says who may file for it.'],
          ['Warrant Desk proposes you, and custodians vote', `Two of three must approve. Then there is ${wait(delays?.accreditation)}.`],
        ]} />
        <h3>Filing a warrant</h3>
        <Steps items={[
          ['Enter the account and the dates', 'One account and one period for each warrant. The form checks both against your country’s rules. A verified account must be verified in your country; one that is not verified can be named by any approved authority.'],
          ['Choose the signed order', `A PDF, JPEG or PNG up to ${MAX_MB} MB is encrypted and sent to the custodians when you file. You can file with any other file, but then you send it to them yourself.`],
          ['File', 'The warrant is public at once and cannot be deleted. You can withdraw it before a decision.'],
          ['Open the records', 'After two approvals, use the same passkey you filed with. The records open in your browser, and you can save them.'],
        ]} />
        <Note tone="info" title="Check that all three custodians can open the order">The warrant’s page shows who can open it and who has. If someone was not ready when you filed, share it with them from there.</Note>
        <h3>Stopping money that is at risk</h3>
        <p>From a warrant’s page you can ask Warrant Desk to block the account it names, for example when it holds the proceeds of a fraud. Give a reason for the public record, and a note only Warrant Desk staff read. Its compliance desk decides and emails you the answer. A blocked account cannot send, receive, move money in or withdraw, but nothing is taken from it. If the warrant hides the account, tell the holder first: a block is public.</p>
      </>
    ) },
    { id: 'custodian', title: 'For custodians', body: (
      <>
        <Steps items={[
          ['Create your organization’s account and switch on your node', 'The node keeps your key share. It has to stay online.'],
          ['Take your seat', 'Warrant Desk gives out the first three seats. After that, a change takes a vote by the custodians.'],
          ['Read the signed order', 'Open it on the warrant’s page. It opens only if it is exactly the file the warrant was filed with. If you cannot open it, ask the authority to share it from the same page: they are emailed, and you are emailed when it is shared.'],
          ['Vote', 'Approve or refuse. A refusal needs a note. Your vote and note are public and final.'],
        ]} />
        <p>You also vote on which authorities may file, on the rules for each country, and on who holds a seat. Rule changes have {wait(delays?.scopeChange)}, and seat changes {wait(delays?.custodianChange)}.</p>
      </>
    ) },
    { id: 'documents', title: 'Documents', body: (
      <>
        <Table cols={['Document', 'Who adds it', 'Who can open it']} rows={[
          { key: 'o', cells: [<b>Signed order</b>, 'The officer who files', 'The three custodians, and that officer'] },
          { key: 'b', cells: [<b>Business papers</b>, 'The business’s owner or admin', 'Warrant Desk staff who check businesses, and the person who added it'] },
          { key: 'a', cells: [<b>Authority papers</b>, 'The authority, or Warrant Desk staff', 'Warrant Desk staff, the person who added it, and the custodians once the authority is proposed'] },
        ]} />
        <h3>How they are protected</h3>
        <List items={[
          'Your browser encrypts the file and its name before sending them. Warrant Desk stores the encrypted copy and holds no key to it.',
          'The file’s key is locked to the passkey of each person who may open it.',
          'Warrant Desk can see a document’s size, its fingerprint, who added it, and who opened it and when.',
          'The fingerprint of an order, and one for an authority’s papers, go on Stellar. If a file were swapped, it would not match.',
        ]} />
        <h3>If someone cannot open a document</h3>
        <p>They have to sign in to Warrant Desk once, so that their passkey is ready to receive documents. After that, anyone who can open the document can share it with them, and opening it does this automatically.</p>
        <h3>Removing a document</h3>
        <p>An order can be removed once no warrant that uses it is waiting for a decision. Business papers can be changed until they are sent for checking. Authority papers stay once custodians have been asked to vote on them.</p>
      </>
    ) },
    { id: 'trust', title: 'What you have to trust', body: (
      <List items={[
        'Two custodians who secretly joined their key shares could open payments outside the process. The registry requires at least two seats to be marked independent of Warrant Desk. On the hosted site the team runs all three custodian nodes, so that mark is not yet a separate organization holding the share.',
        'The app in your browser comes from Warrant Desk. Encryption happens there, so you rely on us to send you the real app.',
        'Warrant Desk can block an account or delay its service. Every block is public, with its reason.',
        'If one custodian is offline, records can still be opened with the other two. If two are offline, they cannot.',
      ]} />
    ) },
    { id: 'check', title: 'Check it yourself', body: (
      <>
        <p>The <Lnk to="/public/log">public record</Lnk> needs no account. Everything in it comes from these contracts on Stellar:</p>
        <Table cols={['Contract', 'What it holds', 'Address']} rows={CONTRACTS.map(([name, key, about]) => ({ key, cells: [<b>{name}</b>, about, <a className="lnk addr wrap" href={explorerContract(chain.contracts[key])} target="_blank" rel="noreferrer">{chain.contracts[key]}</a>] }))} />
        <h3>Public data</h3>
        <p>The same record is available as JSON, without signing in.</p>
        <Table cols={['Address', 'What it returns']} rows={PUBLIC_DATA.map(([path, about]) => ({ key: path, cells: [<a className="lnk" href={path} target="_blank" rel="noreferrer"><code>{path}</code></a>, about] }))} />
      </>
    ) },
    { id: 'words', title: 'Words we use', body: <dl className="gl">{Object.values(GLOSSARY).sort((a, b) => a[0].localeCompare(b[0])).map(([a, b]) => <div key={a}><dt>{a[0].toUpperCase() + a.slice(1)}</dt><dd>{b}</dd></div>)}</dl> },
  ];

  useEffect(() => {
    document.title = 'Guide · Warrant Desk';
  }, []);
  useEffect(() => {
    const el = hash && document.getElementById(hash.slice(1));
    if (el) void el.scrollIntoView();
    else void window.scrollTo(0, 0);
  }, [hash]);
  // Marks the chapter being read in the list beside it.
  useEffect(() => {
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((seen) => seen.forEach((e) => e.isIntersecting && setHere(e.target.id)), { rootMargin: '-15% 0px -75% 0px' });
    document.querySelectorAll('.guide article').forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);

  const links = chapters.map((c) => <a key={c.id} href={`#${c.id}`} aria-current={here === c.id ? 'true' : undefined}>{c.title}</a>);
  return (
    <div className="site">
      <SiteHeader />
      <main className="guide" id="main">
        <nav className="gtoc" aria-label="Chapters">{links}</nav>
        <div>
          <h1>Guide</h1>
          <p className="intro">How to use Warrant Desk, who can see what, and how to check it for yourself.</p>
          <details className="gmenu"><summary><Icon name="menu" size={18} />On this page</summary><nav aria-label="Chapters, short list" onClick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}>{links}</nav></details>
          {chapters.map((c) => <article key={c.id} id={c.id}><h2>{c.title}</h2>{c.body}</article>)}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
