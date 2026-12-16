import { useState } from 'react';
import { Link } from 'react-router-dom';
import { chain } from '../lib/client';
import { describe } from '../lib/describe';
import { date } from '../lib/format';
import { useCouncil, useLog, useMe, useRequesters } from '../lib/queries';
import { Icon, TxLink } from '../ui/kit';
import { SiteFooter, SiteHeader } from '../ui/shell';
import './landing.css';

const FLOW = [
  { icon: 'doc', title: 'File a narrow request', detail: 'An accredited authority names one account and one period. The registry checks jurisdiction and country rules. A refusal goes on the record, too.' },
  { icon: 'users', title: 'Get two approvals', detail: 'Two of three custodians must agree. Each vote is recorded. The holder is notified at filing unless a court has temporarily sealed the warrant.' },
  { icon: 'docCheck', title: 'Disclose only what’s in scope', detail: 'Two nodes produce cryptographic proofs. The filing authority can verify and read the in-scope amounts; the public log records the disclosure, not the amounts.' },
] as const;

const LAYERS = [
  { label: 'The payment', title: 'Amounts stay private', icon: 'lock', rows: [['Balance', 'Encrypted'], ['Payment amount', 'Encrypted']], note: 'The operator cannot read either.' },
  { label: 'The warrant', title: 'Access has a boundary', icon: 'scale', rows: [['Scope', 'One account, one period'], ['Approval', 'Two of three custodians']], note: 'One custodian cannot act alone.' },
  { label: 'The public log', title: 'The decision is public', icon: 'archive', rows: [['On the record', 'Filings, votes, disclosures'], ['Not in the log', 'Payment amounts']], note: 'Anyone can check the record on Stellar.' },
] as const;

function PrivacyPreview() {
  const [layer, setLayer] = useState(0);
  const current = LAYERS[layer];
  return (
    <figure className="privacy-preview" aria-label="How privacy and oversight work">
      <div className="privacy-stage">
        <div className="privacy-orbit" aria-hidden="true" />
        <div id="privacy-layer" className="privacy-stack" aria-live="polite">
          <div className="privacy-document" key={layer}>
            <div className="privacy-document-head">
              <span className="privacy-stamp"><Icon name={current.icon} size={19} /></span>
              <span>{current.label}</span>
            </div>
            <h2>{current.title}</h2>
            <dl>{current.rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            <p>{current.note}</p>
          </div>
        </div>
      </div>
      <div className="privacy-controls" role="group" aria-label="Explore the boundary">
        {LAYERS.map(({ label }, index) => (
          <button key={label} type="button" aria-pressed={layer === index} aria-controls="privacy-layer" onClick={() => setLayer(index)}>{label}</button>
        ))}
      </div>
    </figure>
  );
}

export default function Landing() {
  const me = useMe();
  const council = useCouncil();
  const requesters = useRequesters();
  const log = useLog();
  const names = new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r.name]));
  const entries = log.data?.entries.slice(0, 3) ?? [];
  const phase = council.data?.phase;
  const accountTo = me.data ? '/home' : '/signup';
  const accountLabel = me.data ? 'Open Warrant Desk' : 'Open an account';

  return (
    <div className="site landing">
      <SiteHeader landing />
      <main id="main">
        <section className="landing-width landing-hero" aria-labelledby="landing-title">
          <div className="landing-intro">
            <p className="landing-product"><Icon name="shield" size={17} /> Confidential USDC on Stellar</p>
            <h1 id="landing-title">Private payments.<br />Public oversight.</h1>
            <p className="landing-lead">Hold and send USDC without publishing your balance or payment amounts. An approved warrant can reveal only one account’s transactions for a defined period.</p>
            <div className="landing-actions">
              <Link className="btn pri lg" to={accountTo}>{accountLabel}<Icon name="arrow" size={17} /></Link>
              <Link className="btn sec lg" to="/public/log?tab=events">Explore the public log</Link>
            </div>
          </div>
          <PrivacyPreview />
        </section>

        <div className="landing-network">
          <div className="landing-width">
            <span><Icon name="globe" size={17} /> Stellar {chain.network}</span>
            <Link to="/public/council">
              <span className={`dot ${phase === 'active' ? 'is-active' : ''}`} aria-hidden="true" />
              {phase === 'active' ? 'Custodian council active' : phase === 'forming' ? 'Custodian council forming' : phase === 'resharing' ? 'Custodians refreshing key shares' : 'Custodian council'}
              <Icon name="chevron" size={15} />
            </Link>
          </div>
        </div>

        <section className="landing-width landing-section" id="how-it-works" aria-labelledby="flow-title">
          <div className="landing-section-head">
            <h2 id="flow-title">What happens when an authority requests access?</h2>
            <p>No single custodian, authority, or operator can open the records alone.</p>
          </div>
          <ol className="request-flow">
            {FLOW.map(({ icon, title, detail }, index) => (
              <li key={title}>
                <div className="request-step"><span>{index + 1}</span><Icon name={icon} size={22} /></div>
                <h3>{title}</h3>
                <p>{detail}</p>
              </li>
            ))}
          </ol>
          <Link className="landing-text-link" to="/public/rules">See the rules by country <Icon name="arrow" size={16} /></Link>
        </section>

        <div className="landing-evidence">
          <section className="landing-width landing-section evidence-layout" id="public-record" aria-labelledby="record-title">
            <div className="landing-section-head">
              <h2 id="record-title">The audit trail is public. Payment amounts aren’t.</h2>
              <p>Inspect what the contracts recorded and follow any transaction to Stellar. You don’t need an account to check the log.</p>
              <Link className="landing-text-link" to="/public/log?tab=events">View all events <Icon name="arrow" size={16} /></Link>
            </div>
            <div className="evidence-ledger">
              <h3><Icon name="activity" size={18} /> Latest on-chain events</h3>
              {entries.length ? (
                <ul>
                  {entries.map((event) => (
                    <li key={event.id}>
                      <div><strong>{describe(event, names).title}</strong><time dateTime={event.at}>{date(event.at)} · Ledger {event.ledger.toLocaleString('en-GB')}</time></div>
                      <TxLink tx={event.tx} />
                    </li>
                  ))}
                </ul>
              ) : <p className="evidence-status" role="status">{log.isError ? 'Couldn’t load the public record.' : log.isPending ? 'Reading the public record…' : 'No events recorded yet.'}</p>}
            </div>
          </section>
        </div>

        <section className="landing-width landing-section" aria-labelledby="paths-title">
          <div className="landing-section-head"><h2 id="paths-title">Find your starting point</h2></div>
          <div className="landing-paths">
            <Link to={accountTo}><Icon name="wallet" size={22} /><span><strong>People and businesses</strong><small>Hold, pay, or run payroll with confidential USDC.</small><b>{accountLabel} <Icon name="arrow" size={15} /></b></span></Link>
            <Link to="/public/authorities"><Icon name="landmark" size={22} /><span><strong>Authorities</strong><small>Accredited offices can file a scoped warrant.</small><b>View accredited authorities <Icon name="arrow" size={15} /></b></span></Link>
            <Link to="/public/council"><Icon name="users" size={22} /><span><strong>Custodians</strong><small>Review warrants and hold separate shares of the auditor key.</small><b>Meet the council <Icon name="arrow" size={15} /></b></span></Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
