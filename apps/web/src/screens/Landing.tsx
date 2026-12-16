import { Link } from 'react-router-dom';
import { publicLog, useStore } from '../lib/backend';
import { Icon, Tag } from '../ui/kit';
import { Brand, DemoStrip, ROLES, type Role } from '../ui/shell';

const ORDER: Role[] = ['holder', 'business', 'authority', 'custodian', 'operator', 'public'];

const DOES: Record<Role, string[]> = {
  holder: ['Sign up from any country with ID + selfie', 'Get paid and pay privately', 'Export tax statements', 'See every time anyone looked'],
  business: ['Open an account with KYB checks', 'Wrap USDC into confidential USDC', 'Run payroll in many countries', 'Salaries stay private on-chain'],
  authority: ['Apply for accreditation', 'File a warrant: 1 account, 1 date range', 'Read the statement once 2 of 3 approve', 'Cannot see anything outside the warrant'],
  custodian: ['Hold 1 of 3 shares of the auditor key', 'Approve or reject each warrant', 'Vote to accredit new authorities', 'Run a node that refuses out-of-scope requests'],
  operator: ['Run KYC / KYB with clean cases auto-approved', 'Set country rules and the deny list', 'Propose authorities and custodians', 'Cannot decrypt anyone alone'],
  public: ['Read the transparency log', 'Check who asked, for what, who approved', 'Verify a statement against its hash', 'No sign-in'],
};

const STEPS: { text: string; to: string; role: Role }[] = [
  { text: 'Sign up as an account holder in any country. Try your own country.', to: '/holder/onboard', role: 'holder' },
  { text: 'As Fenwick Systems (UK), wrap USDC and run payroll to staff in Nigeria, Argentina, Vietnam and Germany.', to: '/business', role: 'business' },
  { text: "As Nigeria's tax authority (demo), file a warrant for Ada Okafor, 1 – 31 March 2026.", to: '/authority/new', role: 'authority' },
  { text: 'As two custodians, approve it. On the second approval the nodes decrypt that month only.', to: '/custodian', role: 'custodian' },
  { text: 'Back as the authority, read the statement, then try asking for April. The nodes refuse.', to: '/authority', role: 'authority' },
  { text: 'Open the public log: the warrant, the approvals and the refusal are all there.', to: '/log', role: 'public' },
  { text: 'As Ada, open "Who looked" and see exactly what the tax office received.', to: '/holder/access', role: 'holder' },
];

export default function Landing() {
  const s = useStore();
  const pub = publicLog(s);
  const filed = s.warrants.length;
  const disclosed = s.warrants.filter((w) => w.status === 'disclosed').length;
  const refused = pub.filter((e) => e.kind === 'request_refused' || e.kind === 'contract_rejected').length;
  const countries = new Set(s.accounts.map((a) => a.country)).size;

  return (
    <>
      <DemoStrip />
      <header className="topbar">
        <div className="topbar-in">
          <Brand />
          <span className="tag dark">Choose a role to start</span>
          <nav className="tabs" style={{ marginLeft: 'auto' }} aria-label="Quick links">
            <Link className="tabx" to="/log">
              Public log
            </Link>
            <a className="tabx" href="#how">
              How it works
            </a>
            <a className="tabx" href="#demo">
              Demo path
            </a>
          </nav>
        </div>
      </header>

      <section className="hero">
        <div className="hero-in">
          <div>
            <Tag tone="dark" icon="globe">
              For crypto users in every country · built on Stellar
            </Tag>
            <h1 style={{ marginTop: 16 }}>
              Private dollar payments.
              <br />
              Lawful access that is narrow, approved and public.
            </h1>
            <p className="lead">
              Warrant Desk is how a licensed operator runs confidential USDC on Stellar. Balances and amounts are encrypted, so neighbours,
              employers and the operator itself can't read them. When a tax office, regulator or court needs records, it files a{' '}
              <strong style={{ color: '#fff' }}>warrant for one account and one date range</strong>. Two of three independent custodians must
              approve before anything is decrypted. Every step goes on a public log, and the account holder sees who looked.
            </p>
            <div className="row" style={{ marginTop: 24 }}>
              <a className="btn pri" href="#roles">
                Choose a role <Icon name="arrow" />
              </a>
              <a className="btn sec" href="#demo">
                Follow the 7-step demo
              </a>
            </div>
          </div>
          <div className="card card-p stack" style={{ color: 'var(--text)' }}>
            <span className="lbl">How one warrant works</span>
            <ol className="flow">
              <li>
                <span>
                  <strong>An accredited authority files a warrant</strong>
                  <br />
                  <span className="muted small">One account, one date range, a legal-basis document. The contract refuses anything wider than its country's rule.</span>
                </span>
              </li>
              <li>
                <span>
                  <strong>2 of 3 custodians approve</strong>
                  <br />
                  <span className="muted small">The operator's compliance team, an independent law firm and a consumer advocate each hold one key share.</span>
                </span>
              </li>
              <li>
                <span>
                  <strong>Nodes decrypt that range only</strong>
                  <br />
                  <span className="muted small">The statement goes to the authority. Its hash goes on-chain. Any other date is refused.</span>
                </span>
              </li>
              <li>
                <span>
                  <strong>Everyone can check it</strong>
                  <br />
                  <span className="muted small">The public sees who asked and who approved. The holder sees exactly what was shared.</span>
                </span>
              </li>
            </ol>
          </div>
        </div>
      </section>

      <main className="page stack-l">
        <section className="grid4" aria-label="Live numbers from this demo">
          <div className="card card-p stat">
            <div className="v">{s.accounts.filter((a) => a.review === 'approved').length}</div>
            <div className="k">verified accounts in {countries} countries</div>
          </div>
          <div className="card card-p stat">
            <div className="v">{filed}</div>
            <div className="k">warrants filed · {disclosed} disclosed</div>
          </div>
          <div className="card card-p stat">
            <div className="v">{refused}</div>
            <div className="k">requests refused by contract or nodes</div>
          </div>
          <div className="card card-p stat">
            <div className="v">{s.custodians.filter((c) => c.status === 'active' && c.nodeOnline).length} / 3</div>
            <div className="k">custodian nodes online · 2 needed</div>
          </div>
        </section>

        <section id="roles" className="stack">
          <div className="section-title">
            <h2>Six parties, one product</h2>
            <span className="muted small">Pick one. You can switch at any time from the yellow bar.</span>
          </div>
          <div className="grid3">
            {ORDER.map((r) => (
              <Link key={r} to={ROLES[r].home} className="card role-card">
                <div className="between">
                  <span className="role-icon">
                    <Icon name={ROLES[r].icon} size={22} />
                  </span>
                  <Icon name="arrow" />
                </div>
                <h3>{ROLES[r].label}</h3>
                <p className="muted small">{ROLES[r].who}</p>
                <ul className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
                  {DOES[r].map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </Link>
            ))}
          </div>
        </section>

        <section id="how" className="grid2">
          <div className="card card-p stack">
            <h2>Who joins, and who lets them in</h2>
            <table className="t">
              <thead>
                <tr>
                  <th>Party</th>
                  <th>How they join</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Account holder</th>
                  <td>
                    KYC with the operator: ID document, selfie, sanctions screening. Clean cases are approved by rules in seconds; screening hits go
                    to a human.
                  </td>
                </tr>
                <tr>
                  <th>Business</th>
                  <td>KYB with the operator: registration, directors and owners over 25%. Always reviewed by a human.</td>
                </tr>
                <tr>
                  <th>Authority</th>
                  <td>Applies to the operator, who verifies and proposes it. It is accredited only when 2 of 3 custodians vote yes.</td>
                </tr>
                <tr>
                  <th>Custodian</th>
                  <td>Named at a key ceremony. Replacing one needs the operator's nomination, the candidate's acceptance, 2 of 3 votes and a 7-day wait.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="card card-p stack">
            <h2>Works in every country</h2>
            <p className="muted">
              The operator keeps a rule profile per jurisdiction: how long a warrant may cover, whether it may be kept secret for a while, and how
              long access lasts. Countries without a local profile use the global baseline. Profiles are templates, not legal advice.
            </p>
            <div className="row-s">
              {s.profiles.map((p) => (
                <Tag key={p.id} tone={p.id === 'baseline' ? 'info' : 'mut'}>
                  {p.name}
                  {p.countries === 'all-others' ? ' · every other country' : ` · ${p.countries.length} ${p.countries.length === 1 ? 'country' : 'countries'}`}
                </Tag>
              ))}
            </div>
            <Note />
          </div>
        </section>

        <section id="demo" className="card card-p stack">
          <div className="between">
            <h2>Demo path · about 3 minutes</h2>
            <span className="muted small">Each step opens the right role. Actions in one role show up in the others.</span>
          </div>
          <ol className="flow">
            {STEPS.map((st, i) => (
              <li key={i}>
                <div className="between">
                  <span>{st.text}</span>
                  <Link className="btn sec sm" to={st.to}>
                    <Icon name={ROLES[st.role].icon} size={15} /> Open as {ROLES[st.role].label.split(' (')[0].toLowerCase()}
                  </Link>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="card card-p stack">
          <h2>What is real in this build</h2>
          <div className="grid2">
            <div className="stack-s">
              <span className="lbl">This web app</span>
              <p className="small">
                Every screen and every rule: country profiles, the 2-of-3 vote, scope checks, deny list, embargo, KYC tiers. The rules run in your
                browser against shared demo data so you can play every role in one place.
              </p>
            </div>
            <div className="stack-s">
              <span className="lbl">On Stellar</span>
              <p className="small">
                Confidential USDC is an OpenZeppelin Confidential Token on Soroban with an auditor key. The warrant registry and operator policy
                are Soroban contracts using the same error names you see here. Three custodian nodes hold key shares; an archive keeps events past
                the RPC's 7-day window.
              </p>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}

function Note() {
  return (
    <div className="note info">
      <Icon name="info" />
      <div className="small">
        One rule holds everywhere: <strong>an authority can only file for accounts resident in its own country</strong>. Germany's tax office
        cannot ask about someone living in Argentina.
      </div>
    </div>
  );
}
