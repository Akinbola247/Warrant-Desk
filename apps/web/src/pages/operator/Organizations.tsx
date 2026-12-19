import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName, theCountry } from '../../lib/countries';
import { actionParts } from '../../lib/describe';
import { ago } from '../../lib/format';
import { useCouncil, useProposals, useRequesters } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { AccountLink, AreaField, Await, Btn, Checks, CountryField, Dialog, Empty, ErrorNote, Head, type Invitation, InvitationResult, KV, Lnk, Note, Options, SelectField, Table, Tabs, Tag, TextField, type Tone, TxLink, onSubmit, toast, useAction } from '../../ui/kit';
import { Papers } from '../../ui/documents';
import { useDocuments } from '../../lib/documents';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL } from '../../ui/warrant';
import { ROLE, roleName } from '../org/OrgPage';
import { type BusinessReview, type OnChain, type OpOrg, type PersonReview, useBusinessReviews, useOpOrgs } from './api';
import { ApplicationQueue } from './Applications';
import { useApplicationQueue } from '../../lib/applications';

type Kind = 'business' | 'authority' | 'custodian';
const KIND_TEXT: Record<Kind, [string, string]> = {
  business: ['Business', 'Holds money and runs payroll'],
  authority: ['Authority', 'Files warrants, after custodians vote'],
  custodian: ['Custodian', 'Holds a key share and decides warrants'],
};
const NEXT: Record<Kind, string[]> = {
  business: ['They create the account and send business details', 'You check the details against the register'],
  authority: ['They create the account and add their papers', 'You check the papers and propose them, and custodians vote'],
  custodian: ['They create the account and switch on their node', 'You give them a seat, or propose a replacement if the council is complete'],
};
const emailOk = (v: string) => /^\S+@\S+\.\S+$/.test(v.trim());

function AddOrganization({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>('business');
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  const [authority, setAuthority] = useState('financial_regulator');
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [sent, setSent] = useState<Invitation | null>(null);
  const add = useAction(async () => {
    // If only the invitation failed, trying again must not add the organization twice.
    const id = made ?? (await api<{ id: string }>('/operator/organizations', { kind, legalName: name.trim(), country, ...(kind === 'authority' ? { authorityKind: authority } : {}) })).id;
    setMade(id);
    void qc.invalidateQueries({ queryKey: ['op-orgs'] });
    setSent(await api<Invitation>('/operator/invitations', { orgId: id, email: email.trim(), role: 'owner' }));
  });
  const ok = name.trim().length > 1 && country && emailOk(email);
  if (sent) {
    return (
      <Dialog side title={`${name.trim()} was added`} onClose={onClose} footer={<Btn kind="pri" onClick={onClose}>Done</Btn>}>
        <InvitationResult to={email.trim()} inv={sent} />
        <h3>What happens next</h3>
        <Checks items={NEXT[kind].map((t) => ['todo', t])} />
      </Dialog>
    );
  }
  return (
    <Dialog side title="Add an organization" onClose={onClose} busy={add.busy} footer={<><Btn onClick={onClose} disabled={add.busy}>Cancel</Btn><Btn kind="pri" submit="add-org" busy={add.busy} disabled={!ok}>{made ? 'Send the invitation' : 'Add and send invitation'}</Btn></>}>
      <form id="add-org" onSubmit={onSubmit(() => ok && add.run())}>
        {made ? <Note tone="warn" title={`${name.trim()} was added, but the invitation was not sent`}>Check the email address and send it again.</Note> : (
          <>
            <Options label="Kind of organization" value={kind} onChange={setKind} options={(Object.keys(KIND_TEXT) as Kind[]).map((k) => [k, ...KIND_TEXT[k]])} />
            <TextField label="Legal name" placeholder="Exactly as registered" value={name} onChange={setName} max={120} required />
            <CountryField label="Country" value={country} onChange={setCountry} />
            {kind === 'authority' && <SelectField label="Kind of authority" help="Decides which limits apply to its warrants." value={authority} onChange={setAuthority} options={Object.entries(KIND_LABEL)} />}
          </>
        )}
        <TextField label="Owner’s email" type="email" placeholder="name@organization.com" value={email} onChange={setEmail} required />
        <h3>What happens next</h3>
        <Checks items={[['ok', 'The owner gets an email invitation', 'It works for 14 days and only for that address.'], ...NEXT[kind].map((t): ['ok', string] => ['ok', t])]} />
        <ErrorNote error={add.error} />
      </form>
    </Dialog>
  );
}

function Invite({ org, onClose }: { org: OpOrg; onClose: () => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(org.members ? 'officer' : 'owner');
  const [sent, setSent] = useState<Invitation | null>(null);
  const invite = useAction(async () => {
    setSent(await api<Invitation>('/operator/invitations', { orgId: org.id, email: email.trim(), role }));
    void qc.invalidateQueries({ queryKey: ['op-orgs'] });
  });
  return (
    <Dialog title={sent ? 'Invitation created' : `Invite someone to ${org.legal_name}`} onClose={onClose} busy={invite.busy} footer={sent ? <Btn kind="pri" onClick={onClose}>Done</Btn> : <><Btn onClick={onClose} disabled={invite.busy}>Cancel</Btn><Btn kind="pri" submit="op-invite" busy={invite.busy} disabled={!emailOk(email)}>Send invitation</Btn></>}>
      {sent ? <InvitationResult to={email.trim()} inv={sent} /> : (
        <form id="op-invite" onSubmit={onSubmit(() => emailOk(email) && invite.run())}>
          <TextField label="Email" type="email" placeholder="name@organization.com" help="The invitation works only for this email, for 14 days." value={email} onChange={setEmail} required />
          <SelectField label="Role" help="A role does not let someone sign. The person who created the account gives signing access separately." value={role} onChange={setRole} options={Object.entries(ROLE).map(([r, t]) => [r, `${roleName(r)}: ${t.toLowerCase()}`])} />
          <ErrorNote error={invite.error} />
        </form>
      )}
    </Dialog>
  );
}

/** Businesses waiting to be checked: verify, or send back with what to correct. */
function BusinessChecks() {
  const qc = useQueryClient();
  const reviews = useBusinessReviews();
  const [ask, setAsk] = useState<{ r: BusinessReview; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const decide = useAction(async () => {
    const { r, approve } = ask!;
    await api<{ tx: string | null }>(`/operator/kyb/${r.org_id}`, approve ? { approve } : { approve, note: note.trim() });
    await Promise.all([qc.invalidateQueries({ queryKey: ['op-kyb'] }), qc.invalidateQueries({ queryKey: ['op-orgs'] })]);
    setAsk(null);
    toast(approve ? `${r.legal_name} is verified. Its owner is being emailed.` : 'Sent back. The owner is being emailed.');
  });
  const open = (r: BusinessReview, approve: boolean) => { setNote(''); decide.setError(null); setAsk({ r, approve }); };
  return (
    <Await q={reviews} what="The business checks could not be loaded" lines={6}>
      {({ pending }) => (
        <>
          {pending.length ? pending.map((r) => (
            <article className="prop" key={r.org_id}>
              <div className="sec-h"><div><h3>{r.legal_name}</h3><p>Sent {ago(r.submitted_at)}{r.submitted_by_name && ` by ${r.submitted_by_name}`}. {r.submitter_verified ? `Their identity is verified${r.submitter_country ? ` in ${theCountry(r.submitter_country)}` : ''}.` : 'They have not verified their own identity.'}</p></div><Tag tone="warn">To check</Tag></div>
              <KV rows={[['Registration number', r.business.registrationNumber], ['Register', r.business.registry], ['Address', r.business.address], r.business.website ? ['Website', <Lnk href={r.business.website}>{r.business.website}</Lnk>] : null, ['Country', countryName(r.country)], r.submitted_by_email ? ['Contact', r.submitted_by_email] : null]} />
              <h3>Papers they sent</h3>
              <Papers kind="business" orgId={r.org_id} empty={<p>None. If the register is not enough, send it back and ask for a certificate.</p>} />
              <p><b>Look the number up in the register.</b> Do the name and address match, and is the company active?</p>
              <div className="acts"><Btn kind="pri" first="kyb" onClick={() => open(r, true)}>They match. Verify</Btn><Btn onClick={() => open(r, false)}>Send back with a note</Btn></div>
            </article>
          )) : <Empty icon="checkc" title="No businesses to check">When a business sends its details they appear here.</Empty>}
          {ask?.approve && (
            <Dialog title={`Verify ${ask.r.legal_name}?`} onClose={() => setAsk(null)} busy={decide.busy} footer={<><Btn onClick={() => setAsk(null)} disabled={decide.busy}>Cancel</Btn><Btn kind="pri" busy={decide.busy} onClick={() => decide.run()}>Verify</Btn></>}>
              <Checks items={[['ok', 'Its monthly limit goes away'], ['ok', 'Its legal name is locked'], ['warn', `Approved authorities in ${theCountry(ask.r.country)} can then file warrants about it`]]} />
              <ErrorNote error={decide.error} />
            </Dialog>
          )}
          {ask && !ask.approve && (
            <Dialog title="Send back with a note" onClose={() => setAsk(null)} busy={decide.busy} footer={<><Btn onClick={() => setAsk(null)} disabled={decide.busy}>Cancel</Btn><Btn kind="pri" submit="kyb-back" busy={decide.busy} disabled={!note.trim()}>Send back</Btn></>}>
              <form id="kyb-back" onSubmit={onSubmit(() => note.trim() && decide.run())}>
                <AreaField label="What needs correcting?" max={500} value={note} onChange={setNote} help={`${ask.r.submitted_by_name ?? 'The owner'} will read this exactly as written.`} placeholder="The registered address does not match the register." />
              </form>
              <ErrorNote error={decide.error} />
            </Dialog>
          )}
        </>
      )}
    </Await>
  );
}

/**
 * People waiting for the compliance desk. Only on a server without Self:
 * there, the desk confirms who someone is by its own means.
 */
function PeopleChecks() {
  const qc = useQueryClient();
  const reviews = useBusinessReviews();
  const [ask, setAsk] = useState<{ r: PersonReview; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const decide = useAction(async () => {
    const { r, approve } = ask!;
    await api<{ tx: string | null }>(`/operator/people/${r.user_id}`, approve ? { approve } : { approve, note: note.trim() });
    await qc.invalidateQueries({ queryKey: ['op-kyb'] });
    setAsk(null);
    toast(approve ? `${r.name} is verified. They are being emailed.` : 'Sent back. They are being emailed.');
  });
  const open = (r: PersonReview, approve: boolean) => { setNote(''); decide.setError(null); setAsk({ r, approve }); };
  return (
    <Await q={reviews} what="The identity checks could not be loaded" lines={6}>
      {({ people }) => (
        <>
          <Note tone="info" title="This server does not use Self">People ask Warrant Desk to verify them instead. Confirm who they are and which country issued their passport or ID card, for example on a video call, before you verify them. Someone else at the desk must check you.</Note>
          {people.length ? people.map((r) => (
            <article className="prop" key={r.user_id}>
              <div className="sec-h"><div><h3>{r.name}</h3><p>Asked {ago(r.submitted_at)}. Joined {ago(r.joined_at)}</p></div><Tag tone="warn">To check</Tag></div>
              <KV rows={[['Email', r.email], ['Country of their document', countryName(r.country)]]} />
              <p><b>Check their document yourself.</b> Does the name match, and was it issued by {theCountry(r.country)}?</p>
              <div className="acts"><Btn kind="pri" first="kyc" onClick={() => open(r, true)}>It matches. Verify</Btn><Btn onClick={() => open(r, false)}>Send back with a note</Btn></div>
            </article>
          )) : <Empty icon="checkc" title="Nobody to check">When someone asks to be verified they appear here.</Empty>}
          {ask?.approve && (
            <Dialog title={`Verify ${ask.r.name}?`} onClose={() => setAsk(null)} busy={decide.busy} footer={<><Btn onClick={() => setAsk(null)} disabled={decide.busy}>Cancel</Btn><Btn kind="pri" busy={decide.busy} onClick={() => decide.run()}>Verify</Btn></>}>
              <Checks items={[['ok', 'Their monthly limit goes away'], ['ok', 'Their legal name is locked'], ['warn', `${theCountry(ask.r.country)} is recorded on Stellar as their country, and only its approved authorities can then file warrants about them`]]} />
              <ErrorNote error={decide.error} />
            </Dialog>
          )}
          {ask && !ask.approve && (
            <Dialog title="Send back with a note" onClose={() => setAsk(null)} busy={decide.busy} footer={<><Btn onClick={() => setAsk(null)} disabled={decide.busy}>Cancel</Btn><Btn kind="pri" submit="kyc-back" busy={decide.busy} disabled={!note.trim()}>Send back</Btn></>}>
              <form id="kyc-back" onSubmit={onSubmit(() => note.trim() && decide.run())}>
                <AreaField label="What should they do?" max={500} value={note} onChange={setNote} help={`${ask.r.name} will read this exactly as written.`} placeholder="Reply to our email to arrange a short video call." />
              </form>
              <ErrorNote error={decide.error} />
            </Dialog>
          )}
        </>
      )}
    </Await>
  );
}

export default function Organizations() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const orgs = useOpOrgs();
  const requesters = useRequesters().data?.requesters;
  const proposals = useProposals().data?.proposals;
  const council = useCouncil().data;
  const reviews = useBusinessReviews().data;
  const kyb = reviews?.pending.length ?? 0;
  const desk = reviews?.personMethod === 'desk' || Boolean(reviews?.people.length);
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useTab(['all', 'applications', 'kyb', 'people'] as const, 'all');
  const waitingApps = useApplicationQueue().data?.counts.sent ?? 0;
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [q, setQ] = useState('');
  const [inviting, setInviting] = useState<OpOrg | null>(null);
  const [proposing, setProposing] = useState<OpOrg | null>(null);
  const [last, setLast] = useState<OnChain | null>(null);
  const adding = params.get('new') === '1';
  const setAdding = (on: boolean) => {
    const p = new URLSearchParams(params);
    if (on) p.set('new', '1');
    else p.delete('new');
    setParams(p, { replace: true });
  };
  const propose = useAction(async () => {
    setLast(await api<OnChain>('/operator/proposals', { type: 'accredit', orgId: proposing!.id }));
    await qc.invalidateQueries({ queryKey: ['proposals'] });
    setProposing(null);
  });
  const papers = useDocuments({ kind: 'authority', orgId: proposing?.id }, Boolean(proposing)).data;
  const approved = useMemo(() => new Map((requesters ?? []).map((r) => [r.account, r])), [requesters]);

  /** One status and at most one next action. */
  const state = (o: OpOrg): { label: string; tone: Tone; act?: 'propose' | 'check' } => {
    if (!o.account) return { label: o.members ? 'Account not created' : 'Owner has not joined', tone: 'mut' };
    if (o.kind === 'authority') {
      const r = approved.get(o.account);
      if (r) return r.status === 'active' ? { label: 'Approved to file', tone: 'ok' } : { label: 'Suspended', tone: 'bad', act: 'propose' };
      return { label: 'Ready to propose', tone: 'mut', act: 'propose' };
    }
    if (o.kind === 'custodian') {
      const seat = council?.seats.find((s) => s.custodian?.account === o.account);
      return seat ? { label: `Seat ${seat.seat}`, tone: 'ok' } : o.node_address ? { label: 'Ready for a seat', tone: 'info' } : { label: 'Node not switched on', tone: 'mut' };
    }
    switch (o.verification) {
      case 'approved': return { label: 'Verified', tone: 'ok' };
      case 'pending': case 'on_hold': return { label: 'To check', tone: 'warn', act: 'check' };
      case 'retry': return { label: 'Sent back', tone: 'info' };
      case 'rejected': return { label: 'Not accepted', tone: 'bad' };
      default: return { label: 'Details not sent', tone: 'mut' };
    }
  };
  const statusOf = (o: OpOrg) => {
    const s = state(o);
    const open = s.act === 'propose' && proposals?.find((p) => { const [tag, v] = actionParts(p.action); return tag === 'AccreditRequester' && v[0] === o.account && (p.status === 'open' || p.status === 'queued'); });
    return open ? { label: open.status === 'open' ? 'Custodians voting' : 'Passed, not applied', tone: 'info' as Tone, act: undefined } : s;
  };

  if (ctx?.org.kind !== 'operator') return <NotFound />;
  return (
    <>
      <Head title="Organizations" sub="Businesses, authorities and custodians on Warrant Desk." actions={<Btn kind="pri" icon="plus" onClick={() => setAdding(true)}>Add an organization</Btn>} />
      {last && <Note tone="ok" title={`Proposal #${last.id} is open`} action={<Btn sm to={`/operator/${ctx.org.id}/council?tab=proposals`}>See it</Btn>}>Custodians are being emailed. <TxLink tx={last.tx} /></Note>}
      <Await q={orgs} what="The organizations could not be loaded" lines={6}>
        {({ organizations }) => {
          const all = organizations.filter((o) => o.kind !== 'operator');
          const needle = q.trim().toLowerCase();
          const list = all.filter((o) => (kind === 'all' || o.kind === kind) && o.legal_name.toLowerCase().includes(needle));
          if (!all.length && !waitingApps && tab !== 'applications') return <Empty icon="org" title="No organizations yet" action={<><Btn kind="pri" onClick={() => setAdding(true)}>Add a custodian</Btn><Btn onClick={() => setTab('applications')}>See applications</Btn></>}>Start with the three custodians. Nothing else works until their seats are filled. Custodians can also apply from their own accounts.</Empty>;
          return (
            <>
              <Tabs value={tab} onChange={setTab} tabs={[['all', 'All', all.length], ['applications', 'Applications', waitingApps], ['kyb', 'Businesses to check', kyb], ...(desk ? [['people', 'People to check', reviews?.people.length ?? 0] as ['people', string, number]] : [])]} />
              {tab === 'applications' ? <ApplicationQueue operatorId={ctx.org.id} /> : tab === 'kyb' ? <BusinessChecks /> : tab === 'people' && desk ? <PeopleChecks /> : (
                <>
                  <div className="filters">
                    <TextField label="Search" placeholder="Name" mode="search" value={q} onChange={setQ} />
                    <SelectField label="Kind" value={kind} onChange={(v) => setKind(v as typeof kind)} options={[['all', 'All kinds'], ...(Object.keys(KIND_TEXT) as Kind[]).map((k): [string, string] => [k, KIND_TEXT[k][0]])]} />
                  </div>
                  {list.length ? (
                    <Table
                      cols={['Organization', 'Kind', 'Country', 'Account', 'Status', 'Next']}
                      rows={list.map((o) => {
                        const s = statusOf(o);
                        return {
                          key: o.id,
                          cells: [
                            <><b>{o.legal_name}</b><span className="under">{o.members} {o.members === 1 ? 'person' : 'people'}, added {ago(o.created_at)}</span></>,
                            <>{KIND_TEXT[o.kind as Kind][0]}{o.authority_kind && <span className="under">{KIND_LABEL[o.authority_kind as keyof typeof KIND_LABEL]}</span>}</>,
                            countryName(o.country), o.account ? <AccountLink id={o.account} /> : 'None yet', <Tag tone={s.tone}>{s.label}</Tag>,
                            <span className="acts">{s.act === 'propose' && <Btn sm first="propose" onClick={() => { propose.setError(null); setProposing(o); }}>Propose to custodians</Btn>}{s.act === 'check' && <Btn sm onClick={() => setTab('kyb')}>Check</Btn>}<Btn sm label={`Invite someone to ${o.legal_name}`} onClick={() => setInviting(o)}>Invite</Btn></span>,
                          ],
                        };
                      })}
                    />
                  ) : <Empty icon="search" title="No organization matches" action={<Btn onClick={() => { setQ(''); setKind('all'); }}>Clear search</Btn>}>Check the spelling or choose another kind.</Empty>}
                </>
              )}
            </>
          );
        }}
      </Await>
      {adding && <AddOrganization onClose={() => setAdding(false)} />}
      {inviting && <Invite org={inviting} onClose={() => setInviting(null)} />}
      {proposing && (
        <Dialog side title={`Propose ${proposing.legal_name}`} onClose={() => setProposing(null)} busy={propose.busy} footer={<><Btn onClick={() => setProposing(null)} disabled={propose.busy}>Cancel</Btn><Btn kind="pri" busy={propose.busy} disabled={!papers?.length} onClick={() => propose.run()}>Open the proposal</Btn></>}>
          <p>Custodians vote on whether this {KIND_LABEL[proposing.authority_kind as keyof typeof KIND_LABEL]?.toLowerCase() ?? 'authority'} can file warrants about accounts verified in {theCountry(proposing.country)}, and about accounts that are not verified.</p>
          <h3>1. Check its papers</h3>
          <p>Do they show that this is a real {KIND_LABEL[proposing.authority_kind as keyof typeof KIND_LABEL]?.toLowerCase() ?? 'authority'} in {theCountry(proposing.country)}, and who may file for it? Add any you were sent another way.</p>
          <Papers kind="authority" orgId={proposing.id} canAdd addLabel="Add a paper" empty={<Note tone="warn" title="There are no papers yet">Custodians need at least one to vote. The authority can add them under Organization, or you can add them here.</Note>} />
          <h3>2. Open the vote</h3>
          <Checks items={[['ok', 'Custodians can open every paper listed here'], ['ok', 'Their fingerprint goes on Stellar, so they cannot be swapped later'], ['ok', 'The proposal is public at once'], ['ok', 'Two of three custodians must approve'], ['ok', 'You can withdraw it before it takes effect'], ['warn', 'Its legal name is locked once it is approved']]} />
          <ErrorNote error={propose.error} />
        </Dialog>
      )}
    </>
  );
}
