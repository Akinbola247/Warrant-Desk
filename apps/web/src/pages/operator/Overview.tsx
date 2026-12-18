import type { ReactNode } from 'react';
import { chain } from '../../lib/client';
import { proposalStage, proposalTitle } from '../../lib/describe';
import { ago, plural } from '../../lib/format';
import { useNames } from '../../lib/names';
import { useCouncil, useProposals, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { AccountLink, Await, Btn, Empty, Head, KV, Loading, Note, Row, Rows, Sec, Table, Tabs, Tag, Term, Track } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { type OpStatus, useBusinessReviews, useOpStatus } from './api';

const xlm = (stroops: string, digits: number) => (Number(stroops) / 1e7).toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Each service, what people lose when it is off, and the setting that turns it on. */
const services = (s: OpStatus): { name: string; does: string; on: boolean; lost: string; setting: string }[] => [
  { name: 'Identity checks (Self)', does: 'People can verify with a passport or ID card', on: s.integrations.identityVerification, lost: 'People cannot verify', setting: 'SELF_API_KEY and SELF_FLOW_ID' },
  { name: 'Identity results', does: 'Results from Self are accepted', on: s.integrations.identityWebhook, lost: 'Identity checks never finish', setting: 'SELF_WEBHOOK_SECRET' },
  { name: 'Email', does: 'Codes, invitations and notices are sent', on: s.integrations.email, lost: 'Nobody can sign up, and no notices go out', setting: 'SMTP_URL and MAIL_FROM' },
  { name: 'Verification key', does: 'Records who is verified', on: s.signers.kyc, lost: 'Nobody can be verified', setting: 'KYC_SERVICE_SECRET' },
  { name: 'Admin key', does: 'Seats custodians while the council forms', on: s.signers.admin, lost: 'Custodian seats cannot be filled', setting: 'ADMIN_SECRET' },
  { name: 'Operator key', does: 'Opens proposals and suspends authorities', on: s.signers.operator, lost: 'No proposal can be opened', setting: 'OPERATOR_SECRET' },
  { name: 'Compliance key', does: 'Blocks and unblocks accounts', on: s.signers.complianceDesk, lost: 'Accounts cannot be blocked', setting: 'COMPLIANCE_DESK_SECRET' },
  { name: 'Fee payments', does: `Network fees are paid for users. ${plural(s.signers.relayerChannels, 'paying account')}`, on: s.signers.relayerChannels > 0, lost: 'Nobody can pay, file or vote', setting: 'RELAYER_SECRETS' },
];

function System({ s }: { s: OpStatus }) {
  const council = useCouncil().data;
  const all = services(s);
  const off = all.filter((x) => !x.on);
  const { upkeep: u, counts: n } = s;
  const first = u.soonest[0];
  const gone = u.soonest.some((e) => e.archived);
  const low = !gone && first && (first.days_left ?? 0) < 7;
  return (
    <>
      {off.length ? off.map((x) => <Note key={x.name} tone="warn" title={x.lost}>{x.name} is not set up. Missing setting: <code>{x.setting}</code></Note>) : <Note tone="ok" title="All services are set up" />}
      <Table cols={['Service', 'What it does', 'Status']} rows={all.map((x) => ({ key: x.name, cells: [<b>{x.name}</b>, x.does, <Tag tone={x.on ? 'ok' : 'warn'}>{x.on ? 'Set up' : 'Not set up'}</Tag>] }))} />
      <Sec title={<Term k="upkeep">Network rent</Term>} sub="Contracts and accounts stay on Stellar only while their rent is paid.">
        {!u.running ? <Note tone="bad" title="Nobody is paying the rent">Set <code>RELAYER_SECRETS</code>. Without it the contracts stop working when their time runs out.</Note>
          : !first ? <p>The first check runs when the service starts.</p> : (
            <>
              {gone ? <Note tone="bad" title="Something has run out">It is restored automatically at the next check. Until then, parts of the product may not work.</Note> : low && <Note tone="warn" title="Something runs out in less than a week">It should have been extended already. Check that the paying accounts hold enough XLM.</Note>}
              <Table
                cols={['Nearest to running out', 'Kind', 'n:Days left']}
                rows={u.soonest.map((e) => ({ key: e.kind + e.label, cells: [e.label, e.kind === 'code' ? 'Contract code' : e.kind === 'data' ? 'Stored value' : 'Contract', e.archived ? <Tag tone="bad">Run out</Tag> : <span className={(e.days_left ?? 0) < 7 ? 'neg' : ''}>{Math.max(0, e.days_left ?? 0).toFixed(1)}</span>] }))}
                foot={`Checked every six hours. Anything under 30 days is extended to 90. ${plural(u.watched, 'entry', 'entries')} watched${u.checkedAt ? `, checked ${ago(u.checkedAt)}` : ''}. ${xlm(n.rent_90d, 1)} XLM paid in 90 days.`}
              />
            </>
          )}
      </Sec>
      <Sec title="Usage">
        <KV rows={[
          ['People', `${n.users.toLocaleString('en-GB')}. Checks: ${n.verified.toLocaleString('en-GB')} verified, ${n.in_review} in review, businesses included`],
          ['Accounts', `${n.accounts.toLocaleString('en-GB')}, ${n.pending_accounts ? `${n.pending_accounts} being created` : 'none being created'}`],
          ['Transactions in 24 hours', `${n.relayed_24h.toLocaleString('en-GB')}, costing ${xlm(n.fees_24h, 3)} XLM in fees`],
          council && [<Term k="version">Key version</Term>, council.phase === 'forming' ? 'None yet' : `${council.epoch}${council.phase === 'resharing' ? ', being split again' : ''}`],
        ]} />
      </Sec>
      <details className="more">
        <summary>Event archive and contracts</summary>
        <KV rows={[
          ...(s.archive.length ? s.archive.map((a): [ReactNode, ReactNode] => [`Archive, ${a.stream}`, a.ledger ? `Read up to ledger ${a.ledger.toLocaleString('en-GB')}, ${ago(a.updated_at)}` : 'Not started']) : [['Archive', 'Has not started reading yet'] as [string, string]]),
          ['Warrant register', <AccountLink id={chain.contracts.registry} />], ['Payment token', <AccountLink id={chain.contracts.token} />], ['Account rules', <AccountLink id={chain.contracts.policy} />],
        ]} />
      </details>
    </>
  );
}

function Today({ base }: { base: string }) {
  const council = useCouncil();
  const warrants = useWarrants();
  const proposals = useProposals();
  const kyb = useBusinessReviews();
  const names = useNames();
  if (council.isPending || proposals.isPending || kyb.isPending || warrants.isPending) return <Loading lines={6} />;
  const c = council.data;
  const businesses = kyb.data?.pending ?? [];
  const people = kyb.data?.people ?? [];
  const all = proposals.data?.proposals ?? [];
  const ready = all.filter((p) => proposalStage(p).stage === 'ready');
  const voting = all.filter((p) => p.status === 'open');
  const pending = warrants.data?.warrants.filter((w) => w.status === 'pending') ?? [];
  const seated = c?.seats.filter((s) => s.custodian).length ?? 0;
  const failed = [council, proposals, kyb, warrants].filter((q) => q.isError);
  const mine = businesses.length + people.length + ready.length;
  return (
    <>
      {failed.length > 0 && <Note tone="warn" title="Some of this could not be loaded" action={<Btn sm onClick={() => failed.forEach((q) => void q.refetch())}>Try again</Btn>}>The lists below may be missing work.</Note>}
      {c?.phase === 'forming' && (
        <section className="setup">
          <div className="sec-h"><div><h2>Set up the council</h2><p>Warrants and private payments start when this is done.</p></div>{seated < 3 && <Btn sm kind="pri" to={`${base}/council`}>Fill a seat</Btn>}</div>
          <Track steps={[
            { title: 'Fill three seats', detail: `${seated} of 3. At least two must be independent`, state: seated === 3 ? 'done' : 'now' },
            { title: 'Nodes create the key', detail: 'Automatic', state: seated === 3 ? 'now' : 'todo' },
            { title: 'Council active', detail: 'Warrants can be decided', state: 'todo' },
          ]} />
        </section>
      )}
      <Sec title="Waiting for you" tour="queues">
        {mine ? (
          <Rows>
            {businesses.map((b) => <Row key={b.org_id} icon="org" tone="warn" title={`Check ${b.legal_name}`} to={`${base}/organizations?tab=kyb`} right={<Tag tone="warn">To check</Tag>}>Business details sent {ago(b.submitted_at)}{b.submitted_by_name && ` by ${b.submitted_by_name}`}</Row>)}
            {people.map((r) => <Row key={r.user_id} icon="id" tone="warn" title={`Check ${r.name}`} to={`${base}/organizations?tab=people`} right={<Tag tone="warn">To check</Tag>}>Asked to be verified {ago(r.submitted_at)}</Row>)}
            {ready.map((p) => <Row key={p.id} icon="edit" tone="ok" title={`Apply proposal #${p.id}`} to={`${base}/council?tab=proposals`} right={<Tag tone="ok">Ready</Tag>}>{proposalTitle(p.action, names)}. Custodians approved and the waiting period is over</Row>)}
          </Rows>
        ) : <Empty icon="checkc" title="Nothing is waiting for you">New business checks and passed proposals will appear here.</Empty>}
      </Sec>
      {(pending.length > 0 || voting.length > 0) && (
        <Sec title="Waiting for custodians" sub="For your information. There is nothing you can do to speed these up here." tour="others">
          <Rows>
            {pending.map((w) => { const yes = w.votes.filter((v) => v.approve).length; return <Row key={w.id} icon="scale" title={`Warrant #${w.id}`} to={`/public/warrants/${w.id}`}>{yes} of 2 approvals. The operator cannot decide warrants</Row>; })}
            {voting.map((p) => <Row key={p.id} icon="people" title={`Proposal #${p.id}`} to={`${base}/council?tab=proposals`}>{proposalTitle(p.action, names)}. {p.votes.filter((v) => v.approve).length} of 2 approvals</Row>)}
          </Rows>
        </Sec>
      )}
    </>
  );
}

export default function Overview() {
  const ctx = useOrgContext();
  const status = useOpStatus();
  const [tab, setTab] = useTab(['today', 'system'] as const, 'today');
  if (ctx?.org.kind !== 'operator') return <NotFound />;
  const base = `/operator/${ctx.org.id}`;
  const off = status.data ? services(status.data).filter((s) => !s.on).length : 0;
  return (
    <>
      <Head
        title={tab === 'today' ? 'Today' : 'System health'} sub={tab === 'today' ? 'What is waiting for Warrant Desk staff.' : 'Is everything working for users?'}
        actions={<Btn kind="pri" icon="plus" to={`${base}/organizations?new=1`}>Add an organization</Btn>}
      />
      <Tabs value={tab} onChange={setTab} tabs={[['today', 'Today'], ['system', 'System health', off]]} />
      {tab === 'today' ? <Today base={base} /> : <Await q={status} what="System health could not be loaded" lines={8}>{(s) => <System s={s} />}</Await>}
    </>
  );
}
