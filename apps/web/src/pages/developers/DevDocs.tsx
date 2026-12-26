/** Developer documentation: the client SDK, the server API, webhooks, compliance and limits. */
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { chain } from '../../lib/client';
import { apiUrl, useEventTypes } from '../../lib/developers';
import { useTiers } from '../../lib/limits';
import { Icon, Lnk, Note, Table } from '../../ui/kit';
import { SiteFooter, SiteHeader } from '../../ui/shell';
import { Code } from './parts';

// Every statement here matches what the API and the SDKs do. Keep it that way.

interface Chapter { id: string; title: string; body: ReactNode }

const List = ({ items }: { items: ReactNode[] }) => <ul className="dots-l">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;

const CLIENT: [string, string][] = [
  ['WarrantDesk.connect({ publishableKey, apiUrl?, storage? })', 'Checks the key and loads the deployment’s settings. Call once per page.'],
  ['wd.supports()', 'Whether this browser has passkeys, and whether they can open a private balance (the PRF extension). Check before offering an account.'],
  ['wd.createAccount({ name?, displayName? })', 'Makes a passkey on your site and the account it controls. The account is created on Stellar in a few seconds.'],
  ['wd.signIn({ anyPasskey? })', 'Signs in with a passkey made on your site and unlocks the account in the same prompt.'],
  ['wd.remembered() / wd.forget()', 'The account this browser used last (an address and passkey id, nothing secret), and forgetting it.'],
  ['account.ready(timeoutMs?)', 'Waits until the account exists on Stellar.'],
  ['account.unlock() / account.lock()', 'Derives the account’s private keys from the passkey, or drops them from memory.'],
  ['account.status()', 'On Stellar or not, private payments on, blocked, monthly limit and what moved this month.'],
  ['account.enablePayments(onStep?)', 'Turns on private payments: once per account. Proves in the browser, then one passkey prompt.'],
  ['account.faucet()', 'Test mode only: 10 test USDC, once a day per account.'],
  ['account.moveIn(amount?, onStep?)', 'Makes public USDC on the account private (two prompts). Without an amount, all of it, up to the monthly limit.'],
  ['account.pay(to, amount, onStep?)', 'Pays another Warrant Desk account privately. Accepts incoming money first if that is needed to cover it.'],
  ['account.acceptIncoming(onStep?)', 'Adds private payments received to the spendable balance (one prompt).'],
  ['account.withdraw(to, amount, onStep?)', 'Sends USDC out of the private balance to a public Stellar address. The amount is public.'],
  ['account.balance()', 'Available, incoming and public balances, read in the browser with the person’s keys.'],
  ['account.activity()', 'Everything the account did, with amounts opened by the person’s keys.'],
  ['account.notices()', 'Warrants about the account and blocks: show these to the person.'],
];

const ERRORS: [string, string][] = [
  ['unauthorized', 'The key is wrong, revoked, or for the other mode (test or live).'],
  ['forbidden', 'The page’s web address is not allowed, the app is suspended, or the call is not one an app may make.'],
  ['passkey_dismissed', 'The person closed the passkey prompt. Nothing happened.'],
  ['prf_unsupported', 'The passkey cannot open a private balance. Ask for a recent phone, laptop or security key.'],
  ['no_account', 'That passkey has no account in this app.'],
  ['not_ready', 'The account is not on Stellar yet. Wait and try again.'],
  ['payments_off', 'Private payments are not turned on for this account.'],
  ['recipient_not_ready', 'The recipient has not turned on private payments.'],
  ['blocked / recipient_blocked', 'One side is on Warrant Desk’s public deny list. Nothing was sent.'],
  ['insufficient_funds', 'Not enough available. The message says how much is.'],
  ['over_limit', 'This month’s limit for moving money in or out is used up.'],
  ['council_not_ready', 'The custodians have not made their key yet, so payments are paused.'],
  ['rate_limited', 'Too many requests. Wait a minute.'],
  ['network / unavailable', 'Warrant Desk or Stellar could not be reached. Safe to retry.'],
];

const SERVER: [string, string][] = [
  ['GET /v1/app', 'The app the key belongs to.'],
  ['GET /v1/accounts?q=&after=&limit=', 'Your app’s accounts, newest first. q matches the address or your reference.'],
  ['GET /v1/accounts/{address}', 'One account.'],
  ['PATCH /v1/accounts/{address}', 'Sets your reference for the account: { "reference": "user_123" }, or null.'],
  ['GET /v1/accounts/{address}/notices', 'Warrants and blocks concerning the account.'],
  ['GET /v1/events?type=&account=&after=&limit=', 'Events, newest first. Page with the last event’s created time as after.'],
  ['GET /v1/events/{id}', 'One event.'],
];

const LIMITS: [string, string][] = [
  ['Transactions paid for an app', '2,000 a day'],
  ['Accounts an app can create', '500 a day'],
  ['Open apps you own', '10'],
  ['Keys of each kind in use', '5'],
  ['Allowed web addresses', '20'],
  ['Webhook endpoints', '10'],
  ['Test USDC', '10 a day for each account'],
];

export default function DevDocs() {
  const { hash } = useLocation();
  const [here, setHere] = useState('overview');
  const tiers = useTiers();
  const types = useEventTypes().data?.types;
  const test = chain.network === 'testnet';
  const url = apiUrl();

  const chapters: Chapter[] = [
    { id: 'overview', title: 'What you get', body: (
      <>
        <p>Warrant Desk gives your product private USDC accounts with the compliance already in place. You add two packages: one for your web pages, one for your server. Your users get accounts controlled by passkeys made on your own site, hold USDC whose payment amounts are encrypted on Stellar, and pay each other privately. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount. On the hosted site the team runs the three custodian nodes. Warrant Desk pays the network fees.</p>
        <Table cols={['', 'Your product', 'Warrant Desk']} rows={[
          { key: 1, cells: [<b>The person’s screens</b>, 'Your design, your sign-up, your brand', 'Nothing: the SDK has no screens'] },
          { key: 2, cells: [<b>The money</b>, 'Never holds it, never sees amounts', 'Never holds it either: only the person’s passkey can move it'] },
          { key: 3, cells: [<b>Network fees</b>, 'None', 'Pays them'] },
          { key: 4, cells: [<b>Limits, blocks and warrants</b>, 'Shows the notices to the person', 'Enforces them on Stellar. Two of three custodians must approve a warrant'] },
        ]} />
        {test && <Note tone="info" title="Test mode">This Warrant Desk runs on the Stellar test network. Keys start with pk_test_ and sk_test_, and the USDC is test money with no value. Live keys are not offered yet.</Note>}
      </>
    ) },
    { id: 'quickstart', title: 'Quickstart', body: (
      <>
        <ol className="gsteps">
          <li><b>Create an app</b><span>Sign in, open <Lnk to="/developers">Developers</Lnk> and choose New app. Copy the secret key when it is shown: it is shown once.</span></li>
          <li><b>Allow your site</b><span>Add the web addresses your pages run on, for example https://app.example.com and http://localhost:5173 while you build.</span></li>
          <li><b>Install the SDKs</b><span>From this server, until they are on npm.</span></li>
          <li><b>Connect, create an account, pay</b><span>As below. Your users need a browser with passkeys that support PRF: recent Chrome, Edge and Safari, and most phones.</span></li>
        </ol>
        <Code lang="Install">{`npm install ${url}/sdk/warrant-desk-client.tgz ${url}/sdk/warrant-desk-server.tgz`}</Code>
        <Code lang="Browser">{`import { WarrantDesk, WarrantDeskError, formatUsdc } from '@warrant-desk/client';

const wd = await WarrantDesk.connect({ publishableKey: 'pk_test_…', apiUrl: '${url}' });

const account = wd.remembered() ? await wd.signIn() : await wd.createAccount({ name: user.email });
await account.ready();
await account.enablePayments((step) => console.log(step));${test ? '\nawait account.faucet();' : ''}
await account.moveIn();
await account.pay('C…', '2.50');

const b = await account.balance();
console.log(formatUsdc(b.available), 'USDC available');`}</Code>
        <p>Each slow call takes an <code>onStep</code> callback, called with <code>checking</code>, <code>accepting</code>, <code>proving</code>, <code>signing</code>, <code>sending</code> and <code>done</code>, so you can show progress. Proving takes a few seconds in the browser.</p>
        <p>A complete example, a page and a webhook server, is in the Warrant Desk repository under <code>examples/quickstart</code>.</p>
      </>
    ) },
    { id: 'client', title: 'Client SDK', body: (
      <>
        <p><code>@warrant-desk/client</code> runs in the browser. It uses only the publishable key, which is not a secret: requests are accepted only from your allowed web addresses.</p>
        <Table cols={['Call', 'What it does']} rows={CLIENT.map(([c, d]) => ({ key: c, cells: [<code>{c}</code>, d] }))} />
        <p>Amounts are strings like <code>'2.50'</code> or bigints in units of 0.0000001 USDC. <code>formatUsdc</code> and <code>toUnits</code> convert.</p>
        <h3>Errors</h3>
        <p>Every failure is a <code>WarrantDeskError</code> with a <code>code</code> to branch on and a <code>message</code> fit to show a person.</p>
        <Table cols={['code', 'Meaning']} rows={ERRORS.map(([c, d]) => ({ key: c, cells: [<code>{c}</code>, d] }))} />
      </>
    ) },
    { id: 'passkeys', title: 'Passkeys and keys', body: (
      <>
        <List items={[
          <>The passkey is made for your site’s domain. It signs every transaction, and its PRF output is turned into the account’s private keys in the browser. Neither your server nor Warrant Desk sees them.</>,
          <><b>Keep your domain.</b> A passkey works only on the domain it was made for. If you move to another domain, people cannot open their accounts from it. Make passkeys on the domain you will keep, for example your main domain rather than a preview address.</>,
          <>If a person loses every copy of their passkey, nobody can open the account again. Encourage passkeys that sync, like those in iCloud Keychain or Google Password Manager.</>,
          <>Each account is a Stellar smart account. Its address starts with C, and is what others pay.</>,
        ]} />
      </>
    ) },
    { id: 'server', title: 'Server API', body: (
      <>
        <p>Call it from your server with the secret key as a Bearer token. Never put the secret key in a web page. <code>@warrant-desk/server</code> wraps these calls and checks webhook signatures; it has no dependencies.</p>
        <Code lang="Request">{`curl ${url}/v1/accounts \\
  -H "Authorization: Bearer sk_test_…"`}</Code>
        <Table cols={['Request', 'Returns']} rows={SERVER.map(([c, d]) => ({ key: c, cells: [<code>{c}</code>, d] }))} />
        <p>Errors come back as <code>{'{ "error": "…" }'}</code> with the HTTP status: 401 for a bad key, 403 for a suspended app, 404, 409 and 429.</p>
      </>
    ) },
    { id: 'webhooks', title: 'Webhooks', body: (
      <>
        <p>Add an endpoint under your app’s Webhooks. Each event is sent as a POST with a JSON body:</p>
        <Code lang="Body">{`{
  "id": "4f0c…",
  "type": "payment.received",
  "created": "2026-12-21T10:04:11.000Z",
  "app": "…",
  "livemode": ${!test},
  "data": { "account": "C…", "from": "C…", "ledger": 123456, "tx": "…", "at": "2026-12-21T10:04:09.000Z" }
}`}</Code>
        <h3>Checking the signature</h3>
        <p>The <code>WD-Signature</code> header is <code>t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, where the hex is HMAC-SHA256 of <code>t + "." + body</code> with the endpoint’s signing secret. Check it against the raw body, before parsing, and refuse times more than five minutes away.</p>
        <Code lang="Node">{`import { verifyWebhook } from '@warrant-desk/server';

// rawBody: the exact bytes received
const event = verifyWebhook(rawBody, req.headers['wd-signature'], process.env.WD_WEBHOOK_SECRET);`}</Code>
        <h3>Delivery</h3>
        <List items={[
          'Answer with any 2xx within 10 seconds. Redirects are not followed.',
          'Otherwise it is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours and 24 hours, then marked failed. You can send it again from the console.',
          'The same event can arrive more than once: use its id to handle it once. Order is not guaranteed.',
          'Headers also carry WD-Event-Id and WD-Event-Type.',
          test && typeof window !== 'undefined' && window.location.hostname === 'localhost' ? 'This Warrant Desk runs on your machine, so it delivers to http://localhost too.' : 'Endpoints must be public https addresses.',
        ].filter(Boolean)} />
        <h3>Event types</h3>
        {types ? <Table cols={['Type', 'When']} rows={Object.entries(types).map(([t, d]) => ({ key: t, cells: [<code>{t}</code>, d] }))} /> : <p className="fine">Loading the list…</p>}
        <p>Payment events never carry an amount: amounts are encrypted. Moving money in and withdrawing are public on Stellar, so those events include the amount.</p>
      </>
    ) },
    { id: 'compliance', title: 'Compliance your users get', body: (
      <>
        <p>Every account made through your app is an ordinary Warrant Desk account, under the same contracts and rules as everyone else’s.</p>
        <List items={[
          <>{tiers.open ? `An account can move ${tiers.open} USDC in and ${tiers.open} USDC out each month` : 'Accounts have a monthly limit on moving money in and out'}. Private payments between accounts do not count. Identity verification, which lifts the limit, is not yet available for accounts made through apps.</>,
          'Warrant Desk’s compliance desk can block an account. A blocked account cannot send, receive, move money in or withdraw. Every block is public with its reason.',
          <>An approved authority can file a warrant to see one account’s payments for a period. It is opened only if two of three custodians approve. On the hosted site the team runs the three custodian nodes. Everything is on the <Lnk to="/public/log">public record</Lnk>.</>,
          <>You must show the person their notices: <code>account.notices()</code> in the browser, or the warrant.* and account.blocked events on your server.</>,
          'You never see balances or payment amounts. You see that an account paid another, and when, as everyone can on Stellar. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount.',
        ]} />
        <Note tone="warn" title="Your own obligations">Warrant Desk does not make your product licensed. Depending on where you operate and what you offer, you may need your own licences and checks on your users.</Note>
      </>
    ) },
    { id: 'limits', title: 'Limits', body: (
      <>
        <Table cols={['What', 'Limit']} rows={LIMITS.map(([w, l]) => ({ key: w, cells: [w, l] }))} />
        <p>Requests from a page are also limited per minute. A request over a limit gets HTTP 429.</p>
      </>
    ) },
    { id: 'not-yet', title: 'Not available yet', body: (
      <List items={[
        'Live mode: this Warrant Desk runs on the Stellar test network only.',
        'Identity verification for accounts made through apps, so they keep the monthly limit.',
        'Bank deposits and withdrawals through the SDK. People can still send USDC on Stellar to their account address.',
        'Native iOS and Android SDKs. The client SDK works in mobile browsers.',
        'Packages on npm. Install them from this server for now.',
      ]} />
    ) },
  ];

  useEffect(() => {
    document.title = 'Developers · Warrant Desk';
  }, []);
  useEffect(() => {
    const el = hash && document.getElementById(hash.slice(1));
    if (el) void el.scrollIntoView();
    else void window.scrollTo(0, 0);
  }, [hash]);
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
          <h1>Developers</h1>
          <p className="intro">Private USDC payments, with lawful access built in, inside your own product.</p>
          <details className="gmenu"><summary><Icon name="menu" size={18} />On this page</summary><nav aria-label="Chapters, short list" onClick={(e) => e.currentTarget.closest('details')?.removeAttribute('open')}>{links}</nav></details>
          {chapters.map((c) => <article key={c.id} id={c.id}><h2>{c.title}</h2>{c.body}</article>)}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
