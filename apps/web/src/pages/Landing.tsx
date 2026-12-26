import { useEffect, useRef, useState } from 'react';
import { chain } from '../lib/client';
import { describe } from '../lib/describe';
import { dateTime } from '../lib/format';
import { useTiers } from '../lib/limits';
import { useNames } from '../lib/names';
import { useCouncil, useLog, useMe, useRules } from '../lib/queries';
import { Await, Btn, Icon, type IconName, Lnk, Loading, Note, Row, Rows, Seats, Table } from '../ui/kit';
import { RuleTable } from '../ui/rules';
import { SiteFooter, SiteHeader } from '../ui/shell';
import { helpQuestions } from '../ui/words';
import { eventWarrant } from './public/Log';

// Every statement on this page matches what the contracts and the custodians' nodes do.
// The example payment is an illustration, labelled as one; live figures are read below it.

const PAYER = 'CBENK…7Q2A';
const PAYEE = 'CJUNE…M4XT';

const STORY: [string, string, string][] = [
  ['You send a payment', 'You choose who to pay and how much. Your browser encrypts the amount before it leaves your device.', 'The network records which two accounts paid, and when. The amount is encrypted. The proofs are not yet zero-knowledge, so a proof may still leak something about it.'],
  ['An authority wants to look', 'It must already be approved by the custodians. Then it files a warrant for one account, one period and one legal document.', 'The warrant is public straight away. Where the rules allow it, the account can stay hidden at first.'],
  ['Three custodians decide', 'Each holds one part of the key. Each checks the document and votes in public. Two approvals are needed. On the hosted site the team runs the three nodes.', 'Two refusals end the request, and nothing is opened.'],
  ['Only that period opens', 'Two custodians each supply part of what is needed. The officer who filed puts it together in their own browser.', 'Payments outside those dates stay closed. The public sees that records were opened, not what they said.'],
];

function StoryCard({ n }: { n: number }) {
  return (
    <div className="scard" data-stage={n}>
      <p className="st">{n < 3 ? 'What the public sees' : 'What the authority sees'}</p>
      <dl>
        <div><dt>From</dt><dd className="addr">{PAYER}</dd></div>
        <div><dt>To</dt><dd className="addr">{PAYEE}</dd></div>
        <div><dt>When</dt><dd>12 Oct 2026</dd></div>
        <div className="amt"><dt>Amount</dt><dd className={n < 3 ? 'redact' : ''}>{n < 3 ? 'Hidden' : '42.50 USDC'}</dd></div>
      </dl>
      <div className={`sw ${n ? 'on' : ''}`}>
        <b>{n ? 'Warrant for 1 Sep to 30 Nov 2026' : 'No warrant'}</b>
        <span>{['Nobody has asked to look', 'Waiting for the custodians', 'Two of three have approved', 'Records opened for these dates'][n]}</span>
        {n > 0 && <Seats votes={n === 1 ? [] : [{ seat: 1, approve: true }, { seat: 2, approve: true }]} />}
      </div>
    </div>
  );
}

const SEES: [string, string | null, string | null][] = [
  ['You', 'Yes', 'Yes'],
  ['The person you pay', null, 'That payment'],
  ['The public', null, null],
  ['Warrant Desk', null, null],
  ['One custodian alone', null, null],
  ['An authority with an approved warrant', 'For those dates', 'For those dates'],
];

const DOES: [IconName, string, string[]][] = [
  ['wallet', 'People', ['Send and receive USDC with the amount hidden', 'Add money from an exchange, an employer or another wallet', 'Withdraw to any Stellar address that accepts USDC', 'See every request about your account, and how it was decided']],
  ['org', 'Businesses', ['Share one account and choose who can sign for it', 'Pay a whole team from one spreadsheet', 'Each person sees only their own amount', 'Invite colleagues as admins, officers or viewers']],
  ['scale', 'Authorities', ['File for one account and one period', 'Send the signed order to the custodians, encrypted. Only its fingerprint is published', 'Follow each custodian’s vote', 'Open the records in your browser and save them']],
  ['shield', 'Custodians', ['Hold one of three key shares', 'Read the signed order, checked against the one that was filed', 'Approve or refuse, with a public note', 'Vote on rules, seats and which authorities may file']],
];

const LENS = {
  you: ['You', '42.50 USDC', 'You and the person you pay see the amount.'],
  public: ['The public', 'Hidden', 'Anyone can see that a payment happened between two addresses. The amount is encrypted.'],
  warrant: ['Approved warrant', '42.50 USDC', 'An authority whose warrant was approved sees it, only for the account and dates in that warrant.'],
} as const;

function Slip() {
  const [who, setWho] = useState<keyof typeof LENS>('you');
  const [, amount, about] = LENS[who];
  return (
    <div className="slip">
      <div className="seg" role="group" aria-label="Who is looking at this example payment">
        {(Object.keys(LENS) as (keyof typeof LENS)[]).map((k) => <button key={k} type="button" aria-pressed={k === who} onClick={() => setWho(k)}>{LENS[k][0]}</button>)}
      </div>
      <dl aria-live="polite">
        <div><dt>From</dt><dd className="addr">{PAYER}</dd></div>
        <div><dt>To</dt><dd className="addr">{PAYEE}</dd></div>
        <div><dt>When</dt><dd>12 Oct 2026, 18:40</dd></div>
        <div className="amt"><dt>Amount</dt><dd className={who === 'public' ? 'redact' : ''}>{amount}</dd></div>
      </dl>
      <p>{about}</p>
      <small>An example payment</small>
    </div>
  );
}

/** Sections rise into view once, unless the person prefers less motion. */
function useReveal(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const land = root.current;
    if (!land || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const io = new IntersectionObserver((seen) => {
      for (const e of seen) {
        if (!e.isIntersecting && e.boundingClientRect.top >= (e.rootBounds?.top ?? 0)) continue;
        e.target.classList.add('in');
        io.unobserve(e.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    land.classList.add('fx');
    land.querySelectorAll('.rv').forEach((e) => io.observe(e));
    return () => {
      io.disconnect();
      land.classList.remove('fx');
    };
  }, [root]);
}

/** The step of the story in the middle of the screen. */
function useStory(root: React.RefObject<HTMLElement | null>) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!root.current || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((seen) => seen.forEach((e) => e.isIntersecting && setStep(Number((e.target as HTMLElement).dataset.step))), { rootMargin: '-45% 0px -45% 0px' });
    root.current.querySelectorAll('[data-step]').forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [root]);
  return step;
}

const Yn = ({ v }: { v: string | null }) => <span className={`yn ${v ? 'y' : 'n'}`}><Icon name={v ? 'check' : 'lock'} size={15} />{v ?? 'No'}</span>;

function Status() {
  const council = useCouncil();
  if (council.isPending) return <Loading lines={3} />;
  if (!council.data) return <Note tone="warn" title="Live status is not available" action={<Btn sm onClick={() => council.refetch()}>Try again</Btn>}>Accounts and payments are not affected. Try again in a minute.</Note>;
  const { phase, seats } = council.data;
  const filled = seats.filter((s) => s.custodian).length;
  if (phase === 'forming') return <Note tone="info" title="The custodians are still being appointed">{filled} of 3 seats {filled === 1 ? 'is' : 'are'} filled. Private payments and warrants start when all three are in place.</Note>;
  if (phase === 'resharing') return <Note tone="info" title="The custodians are refreshing their key shares">Warrants can be filed and decided. Records can be opened again when this is done.</Note>;
  return <p className="ok-l"><Icon name="checkc" />All three custodians are in place. Warrants can be decided.</p>;
}

function Latest() {
  const log = useLog();
  const names = useNames();
  return (
    <Await q={log} what="The public record could not be loaded" lines={3}>
      {({ entries }) => (entries.length ? (
        <Rows>
          {entries.slice(0, 3).map((e) => {
            const d = describe(e, names);
            const id = eventWarrant(e.name, e.fields);
            return <Row key={e.id} icon={d.area === 'warrant' ? 'scale' : 'log'} title={d.title} to={id ? `/public/warrants/${id}` : '/public/log?tab=events'}>{dateTime(e.at)}{d.detail && `. ${d.detail}`}</Row>;
          })}
        </Rows>
      ) : <p className="intro">Nothing has been recorded yet. The first event will appear here.</p>)}
    </Await>
  );
}

export default function Landing() {
  const me = useMe().data;
  const tiers = useTiers();
  const rules = useRules().data;
  const root = useRef<HTMLElement>(null);
  useReveal(root);
  const step = useStory(root);
  const test = chain.network === 'testnet';
  const start = me ? <Btn kind="pri" to="/home">Open your account</Btn> : <Btn kind="pri" to="/signup">Create an account</Btn>;
  useEffect(() => {
    document.title = 'Warrant Desk: private payments, public oversight';
  }, []);

  return (
    <div className="site">
      <SiteHeader landing />
      <main className="land" id="main" ref={root}>
        <section className="hero">
          <div>
            <h1>Private payments.<br />Public oversight.</h1>
            <p>Hold and send USDC without showing the world your balance. If an authority wants to look, it has to ask in public, and two of three custodians have to agree. On the hosted site the team runs the three custodian nodes. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount.</p>
            <div className="acts">{start}<Btn to="/public/log">Read the public record</Btn></div>
            {test && <p className="fine">Running on Stellar’s test network. Money here is test money.</p>}
          </div>
          <Slip />
        </section>

        <section className="paths">
          <h2 className="rv">What brings you here?</h2>
          <div>
            <article className="rv"><h3>I want to send or hold money</h3><p>A personal account takes a name, an email and your device’s passkey.</p>{me ? <Btn to="/home">Open your account</Btn> : <Btn to="/signup">Create an account</Btn>}</article>
            <article className="rv"><h3>I represent a business, authority or custodian</h3><p>Create your own account, then choose Add an organization. A business is set up straight away. An authority or a custodian applies, and Warrant Desk checks its papers first. Invited by Warrant Desk? Open the link in your email.</p><a className="btn sec" href="#does"><span>See what you can do</span></a></article>
            <article className="rv"><h3>I want to check who has asked for what</h3><p>Every warrant, vote and refusal is public. No account needed.</p><Btn to="/public/log">Open the public record</Btn></article>
          </div>
        </section>

        <section className="story" id="how">
          <h2 className="rv">Follow one payment</h2>
          <div className="sgrid">
            <ol>
              {STORY.map(([t, d, x], i) => (
                <li key={t} data-step={i} className={i === step ? 'now' : ''}>
                  <div className="rv"><span className="sn">{i + 1}</span><h3>{t}</h3><p>{d}</p><p className="fine">{x}</p></div>
                  <div className="sin rv"><StoryCard n={i} /></div>
                </li>
              ))}
            </ol>
            <div className="stick" aria-hidden="true"><div id="storyv"><StoryCard n={step} /></div></div>
          </div>
        </section>

        <section className="sees" id="sees">
          <h2 className="rv">Who sees what</h2>
          <p className="intro rv">Privacy here has clear edges. The amount is encrypted. The proofs are not yet zero-knowledge, so a proof may still leak something about it. Everyone can see which two accounts made a payment, and every warrant and vote. On the hosted site the team runs the three custodian nodes.</p>
          <div className="rv"><Table cols={['Who', 'Your balance', 'A payment’s amount']} rows={SEES.map(([who, a, b]) => ({ key: who, cells: [<b>{who}</b>, <Yn v={a} />, <Yn v={b} />] }))} /></div>
          <p className="fine rv">Money is public at the moment it enters or leaves a private balance. Anyone can see those amounts.</p>
        </section>

        <section className="does" id="does">
          <h2 className="rv">What you can do here</h2>
          <div>{DOES.map(([icon, t, list]) => <article key={t} className="rv"><h3><Icon name={icon} size={22} />{t}</h3><ul className="dots-l">{list.map((x) => <li key={x}>{x}</li>)}</ul></article>)}</div>
        </section>

        <section className="power">
          <div className="rv"><h2>What Warrant Desk cannot do</h2><ul>{['Read your balance or the amount of a payment', 'Approve a warrant, or speed one up', 'Move your money', 'Reverse a payment you have sent', 'Bring back a passkey you have lost'].map((x) => <li key={x}><Icon name="x" />{x}</li>)}</ul></div>
          <div className="rv"><h2>What it can do, in public</h2><ul>{['Block an account, with a published reason', 'Suspend an authority, with a published reason', 'Propose new rules, authorities and custodians, for the custodians to vote on'].map((x) => <li key={x}><Icon name="check" />{x}</li>)}</ul></div>
        </section>

        <section className="limits">
          <h2 className="rv">The limits on everyone</h2>
          <div className="rv">
            <h3>How far an authority can look</h3>
            <p>The network enforces these rules. Changing them takes a custodian vote and a public wait.</p>
            {rules?.profiles.baseline ? <RuleTable rules={rules.profiles.baseline} /> : <p><b>{rules ? 'No rules are in force yet, so no authority can file a warrant.' : 'The rules are read from the network.'}</b></p>}
            <p><Lnk to="/public/rules">See the rules by country</Lnk></p>
          </div>
          <div className="rv">
            <h3>How much you can move in and out each month</h3>
            <p>Private payments between accounts are never counted.</p>
            <dl className="tiers">
              <div><dt>{tiers.open ? `${tiers.open} USDC` : 'A monthly limit'}</dt><dd>each way, before you verify</dd></div>
              <div><dt>{tiers.verified ? `${tiers.verified} USDC` : 'No limit'}</dt><dd>{tiers.verified ? 'each way, ' : ''}once you or your business are verified</dd></div>
            </dl>
          </div>
        </section>

        <section className="live">
          <div className="rv"><h2>Right now</h2><Status /></div>
          <div className="rv"><Latest /></div>
        </section>

        <section className="faq" id="faq">
          <h2 className="rv">Questions people ask first</h2>
          <div className="rv">
            {[
              ...helpQuestions(tiers),
              ['Will I be told if someone asks about me?', 'Usually as soon as the warrant is filed, in the app and by email. Some authorities may delay that notice for a limited time. The rules by country say which.'],
              ['What does it cost?', `Warrant Desk pays the network fee for each payment.${test ? ' Today it runs on a test network with test money.' : ''}`],
              ['What do I need to start?', 'A name, an email and a device with a fingerprint, face or screen lock. To remove the monthly limit, verify your identity with a passport or ID card with a chip.'],
            ].map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
        </section>

        <section className="last">
          <div className="rv">
            <h2>{test ? 'Try it with test money' : 'Start with a small payment'}</h2>
            <p>{test ? 'Create an account, get 10 test USDC and send a private payment. It takes a few minutes.' : 'Create an account, add USDC and send a private payment. It takes a few minutes.'}</p>
            <div className="acts">{start}{!me && <Btn to="/signin">Sign in</Btn>}</div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
