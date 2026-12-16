import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { type Requester, useRequesters } from '../../lib/queries';
import { useTab } from '../../lib/useTab';
import { ago, dateTime } from '../../lib/format';
import { AccountLink, Country, CountrySelect, Dialog, Empty, ErrorNote, Field, Icon, type Invitation, InvitationResult, Loading, Note, PageHead, SearchInput, Seg, Spinner, Tabs, Tag, type Tone, TxLink, useAction, useToast } from '../../ui/kit';
import { KIND_LABEL } from '../../ui/warrant';
import { type BusinessReview, type OnChain, type OpOrg, useBusinessReviews, useOpOrgs } from './api';

type Kind = 'business' | 'authority' | 'custodian';
const KIND_HELP: Record<Kind, string> = {
  authority: 'Files warrants once custodians accredit it',
  custodian: 'Holds a seat and a key share',
  business: 'Holds and pays confidential USDC',
};

function OnboardDialog({ onClose, onDone }: { onClose: () => void; onDone: (name: string, to: string, inv: Invitation) => void }) {
  const [kind, setKind] = useState<Kind>('authority');
  const [legalName, setLegalName] = useState('');
  const [country, setCountry] = useState('');
  const [authorityKind, setAuthorityKind] = useState('tax_authority');
  const [email, setEmail] = useState('');
  const create = useAction(async () => {
    const { id } = await api<{ id: string }>('/operator/organizations', {
      kind, legalName: legalName.trim(), country, ...(kind === 'authority' ? { authorityKind } : {}),
    });
    const inv = await api<Invitation>('/operator/invitations', { orgId: id, email: email.trim(), role: 'owner' });
    onDone(legalName.trim(), email.trim(), inv);
  });
  const ok = legalName.trim() && country && /^\S+@\S+\.\S+$/.test(email.trim());
  return (
    <Dialog
      title="Onboard an organization"
      sub="You create the organization and invite its owner. Its owner then creates a passkey and the organization’s account."
      icon="building"
      onClose={onClose}
      wide
      footer={<><button className="btn sec" onClick={onClose}>Cancel</button><button className="btn pri" form="onboard" disabled={create.busy || !ok}>{create.busy && <Spinner />}{create.busy ? 'Creating…' : 'Create and invite owner'}</button></>}
    >
      <form
        id="onboard"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          create.run();
        }}
      >
        <div className="grid3" style={{ gap: 8 }}>
          {(['authority', 'custodian', 'business'] as Kind[]).map((k) => (
            <label key={k} className="choice">
              <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
              <span className="stack-s" style={{ gap: 2 }}><b>{k[0].toUpperCase() + k.slice(1)}</b><span className="xs muted">{KIND_HELP[k]}</span></span>
            </label>
          ))}
        </div>
        <div className="grid2">
          <Field label="Legal name" htmlFor="org-name"><input id="org-name" className="in" value={legalName} onChange={(e) => setLegalName(e.target.value)} required autoFocus /></Field>
          <Field label="Country" htmlFor="org-country"><CountrySelect id="org-country" value={country} onChange={setCountry} /></Field>
          {kind === 'authority' && (
            <Field label="Kind of authority" htmlFor="org-ak" help="Decides which scope rules apply to its warrants.">
              <select id="org-ak" className="in" value={authorityKind} onChange={(e) => setAuthorityKind(e.target.value)}>
                {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
          )}
          <Field label="Owner’s email" htmlFor="org-email" help="They receive an invitation link."><input id="org-email" type="email" className="in" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
        </div>
        {kind === 'authority' && <Note tone="info">Creating an authority does not let it file. After it creates its account, propose its accreditation; two custodians must approve.</Note>}
        {kind === 'business' && <Note tone="mut">Businesses can also sign up themselves; they then complete business verification from their organization settings.</Note>}
        <ErrorNote error={create.error} />
      </form>
    </Dialog>
  );
}

function InviteDialog({ org, onClose, onDone }: { org: OpOrg; onClose: () => void; onDone: (to: string, inv: Invitation) => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('officer');
  const invite = useAction(async () => {
    const inv = await api<Invitation>('/operator/invitations', { orgId: org.id, email: email.trim(), role });
    onDone(email.trim(), inv);
  });
  return (
    <Dialog
      title={`Invite someone to ${org.legal_name}`}
      icon="userPlus"
      onClose={onClose}
      footer={<><button className="btn sec" onClick={onClose}>Cancel</button><button className="btn pri" form="op-invite" disabled={invite.busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>{invite.busy && <Spinner />}Send invitation</button></>}
    >
      <form
        id="op-invite"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          invite.run();
        }}
      >
        <Field label="Email" htmlFor="op-inv"><input id="op-inv" type="email" className="in" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></Field>
        <Field label="Role" htmlFor="op-role" help="Officers sign for the organization once the account’s creator gives them access.">
          <select id="op-role" className="in" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="owner">Owner</option><option value="admin">Admin</option><option value="officer">Officer</option><option value="member">Member</option>
          </select>
        </Field>
        <ErrorNote error={invite.error} />
      </form>
    </Dialog>
  );
}

/** Businesses waiting for the compliance desk: approve, or return with what to correct. */
function BusinessReviews({ onDecided }: { onDecided: (msg: string) => void }) {
  const qc = useQueryClient();
  const reviews = useBusinessReviews();
  const [returning, setReturning] = useState<BusinessReview | null>(null);
  const [approving, setApproving] = useState<BusinessReview | null>(null);
  const [note, setNote] = useState('');
  const decide = useAction(async (r: BusinessReview, approve: boolean) => {
    const res = await api<{ tx: string | null }>(`/operator/kyb/${r.org_id}`, approve ? { approve } : { approve, note: note.trim() });
    await Promise.all([qc.invalidateQueries({ queryKey: ['op-kyb'] }), qc.invalidateQueries({ queryKey: ['op-orgs'] })]);
    setReturning(null);
    setApproving(null);
    setNote('');
    const msg = approve ? `${r.legal_name} verified` : `${r.legal_name} asked to correct its registration`;
    onDecided(res.tx ? `${msg} · recorded on-chain` : msg);
  });
  if (reviews.isLoading) return <Loading />;
  const list = reviews.data?.pending ?? [];
  return (
    <>
      <div className="card-b" style={{ paddingBottom: 0 }}>
        <Note tone="info" title="Check each registration against the official register">Approval records the business as verified on-chain, in its country. Returning it sends your note to the business as written.</Note>
      </div>
      {!list.length ? <Empty icon="checkCircle" title="No business is waiting">Businesses appear here when they submit their registration.</Empty> : (
        <div className="scroll-x">
          <table className="t">
            <thead><tr><th>Business</th><th>Registration</th><th>Submitted by</th><th className="right">Decision</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.org_id}>
                  <th>{r.legal_name}<span className="sub"><Country code={r.country} /> · {r.business.address}</span></th>
                  <td>
                    <span className="mono">{r.business.registrationNumber}</span>
                    <span className="sub">{r.business.registry}{r.business.website && <> · <a href={r.business.website} target="_blank" rel="noreferrer">website <Icon name="external" size={11} /></a></>}</span>
                  </td>
                  <td>{r.submitted_by_name}<span className="sub">{r.submitted_by_email} · identity verified{r.submitter_country ? ` (${r.submitter_country})` : ''} · <span title={dateTime(r.submitted_at)}>{ago(r.submitted_at)}</span></span></td>
                  <td className="right nowrap">
                    <span className="row-s" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn sm sec" disabled={decide.busy} onClick={() => setReturning(r)}>Return</button>
                      <button className="btn sm pri" disabled={decide.busy} onClick={() => setApproving(r)}>Approve</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {approving && (
        <Dialog
          title={`Verify ${approving.legal_name}?`}
          sub="It is recorded as a verified business on-chain, and can then receive and pay confidential USDC."
          icon="docCheck"
          tone="ok"
          onClose={() => setApproving(null)}
          footer={<><button className="btn sec" onClick={() => setApproving(null)}>Cancel</button><button className="btn ok-solid" disabled={decide.busy} onClick={() => decide.run(approving, true)}>{decide.busy && <Spinner />}Approve business</button></>}
        >
          <dl className="kv">
            <dt>Registration</dt><dd className="mono">{approving.business.registrationNumber}</dd>
            <dt>Registry</dt><dd>{approving.business.registry}</dd>
            <dt>Address</dt><dd>{approving.business.address}</dd>
            <dt>Country</dt><dd><Country code={approving.country} /></dd>
          </dl>
          <ErrorNote error={decide.error} />
        </Dialog>
      )}
      {returning && (
        <Dialog
          title={`Return ${returning.legal_name}’s registration`}
          sub="The business sees your note and can submit again."
          icon="back"
          tone="warn"
          onClose={() => setReturning(null)}
          footer={<><button className="btn sec" onClick={() => setReturning(null)}>Cancel</button><button className="btn pri" form="kyb-return" disabled={decide.busy || !note.trim()}>{decide.busy && <Spinner />}Return to the business</button></>}
        >
          <form
            id="kyb-return"
            onSubmit={(e) => {
              e.preventDefault();
              decide.run(returning, false);
            }}
          >
            <Field label="What must it correct?" htmlFor="kyb-note" help="Shown to the business as written.">
              <textarea id="kyb-note" className="in" value={note} onChange={(e) => setNote(e.target.value)} required autoFocus placeholder="e.g. The registration number does not match the company name on the register." />
            </Field>
          </form>
          <ErrorNote error={decide.error} />
        </Dialog>
      )}
    </>
  );
}

function OrgState({ o, req }: { o: OpOrg; req?: Requester }) {
  if (o.kind === 'authority') return req ? <Tag tone={req.status === 'active' ? 'ok' : 'bad'} icon={req.status === 'active' ? 'checkCircle' : 'ban'}>{req.status === 'active' ? 'Accredited' : 'Suspended'}</Tag> : <Tag tone="mut">Not accredited</Tag>;
  if (o.kind === 'business') {
    const [tone, label]: [Tone, string] = o.verification === 'approved' ? ['ok', 'Verified'] : o.verification === 'pending' || o.verification === 'on_hold' ? ['warn', 'In review'] : o.verification === 'retry' ? ['warn', 'Returned to business'] : o.verification === 'rejected' ? ['bad', 'Rejected'] : ['mut', 'Not verified'];
    return <Tag tone={tone}>{label}</Tag>;
  }
  if (o.kind === 'custodian') return o.node_address ? <Tag tone="ok" icon="server">Node registered</Tag> : <Tag tone="mut">No node</Tag>;
  return null;
}

export default function Organizations() {
  const qc = useQueryClient();
  const orgs = useOpOrgs();
  const requesters = useRequesters();
  const kyb = useBusinessReviews();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useTab(['all', 'kyb'] as const, 'all');
  const [toast, say] = useToast();
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [q, setQ] = useState('');
  const [inviteFor, setInviteFor] = useState<OpOrg | null>(null);
  const [last, setLast] = useState<OnChain | null>(null);
  const [created, setCreated] = useState<{ to: string; inv: Invitation } | null>(null);
  const onboarding = params.get('new') === '1';
  const setOnboarding = (on: boolean) => {
    const p = new URLSearchParams(params);
    if (on) p.set('new', '1');
    else p.delete('new');
    setParams(p, { replace: true });
  };

  const accredit = useAction(async (o: OpOrg) => {
    setLast(await api<OnChain>('/operator/proposals', { type: 'accredit', orgId: o.id }));
    await qc.invalidateQueries({ queryKey: ['proposals'] });
    say(`Accreditation of ${o.legal_name} proposed to the custodians`);
  });

  const accredited = useMemo(() => new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r])), [requesters.data]);
  if (orgs.isLoading) return <Loading />;
  const all = (orgs.data?.organizations ?? []).filter((o) => o.kind !== 'operator');
  const list = all.filter((o) => (kind === 'all' || o.kind === kind) && (!q.trim() || o.legal_name.toLowerCase().includes(q.trim().toLowerCase())));
  const count = (k: Kind) => all.filter((o) => o.kind === k).length;

  return (
    <div className="stack-l">
      {toast}
      <PageHead
        title="Organizations"
        sub="Authorities, custodians and businesses. You create each one and invite its owner; authorities are then accredited by the custodians, not by you."
        actions={<button className="btn pri" onClick={() => setOnboarding(true)}><Icon name="plus" size={15} />Onboard an organization</button>}
      />
      {created && <InvitationResult to={created.to} inv={created.inv} onClose={() => setCreated(null)} />}
      {last && <Note tone="ok" title={`Proposal #${last.id} opened`}>The custodians vote on it next. <TxLink tx={last.tx} /></Note>}
      <ErrorNote error={accredit.error} />

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['all', 'All organizations', all.length], ['kyb', 'Business verification', kyb.data?.pending.length ?? 0]]} value={tab} onChange={setTab} />
        </div>
        {tab === 'kyb' ? <BusinessReviews onDecided={say} /> : (
          <>
            <div className="toolbar">
              <Seg options={[['all', `All · ${all.length}`], ['authority', `Authorities · ${count('authority')}`], ['custodian', `Custodians · ${count('custodian')}`], ['business', `Businesses · ${count('business')}`]]} value={kind} onChange={setKind} label="Kind" />
              <SearchInput value={q} onChange={setQ} placeholder="Search by name" />
            </div>
            {!list.length ? (
              <Empty icon="building" title={all.length ? 'No organization matches' : 'No organizations yet'} action={!all.length && <button className="btn pri" onClick={() => setOnboarding(true)}><Icon name="plus" size={15} />Onboard the first one</button>}>
                {all.length ? 'Try another filter.' : 'Start with three custodians, then the authorities.'}
              </Empty>
            ) : (
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>Organization</th><th>Kind</th><th>Country</th><th className="num">Members</th><th>Account</th><th>State</th><th /></tr></thead>
                  <tbody>
                    {list.map((o) => {
                      const req = o.account ? accredited.get(o.account) : undefined;
                      return (
                        <tr key={o.id}>
                          <th>{o.legal_name}<span className="sub">Created {ago(o.created_at)}</span></th>
                          <td>{o.kind[0].toUpperCase() + o.kind.slice(1)}{o.authority_kind && <span className="sub">{KIND_LABEL[o.authority_kind as keyof typeof KIND_LABEL]}</span>}</td>
                          <td><Country code={o.country} /></td>
                          <td className="num">{o.members}</td>
                          <td className="nowrap">{o.account ? <AccountLink id={o.account} /> : <span className="small muted">Not created</span>}</td>
                          <td><OrgState o={o} req={req} /></td>
                          <td className="right nowrap">
                            <span className="row-s" style={{ justifyContent: 'flex-end' }}>
                              <button className="btn sm ghost" onClick={() => setInviteFor(o)}><Icon name="userPlus" size={14} />Invite</button>
                              {o.kind === 'authority' && !req && (
                                <button className="btn sm sec" disabled={!o.account || accredit.busy} title={o.account ? '' : 'The authority must create its account first'} onClick={() => accredit.run(o)}>
                                  Propose accreditation
                                </button>
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {onboarding && (
        <OnboardDialog
          onClose={() => setOnboarding(false)}
          onDone={(name, to, inv) => {
            setOnboarding(false);
            say(`${name} created`);
            setCreated({ to, inv });
            qc.invalidateQueries({ queryKey: ['op-orgs'] });
          }}
        />
      )}
      {inviteFor && (
        <InviteDialog
          org={inviteFor}
          onClose={() => setInviteFor(null)}
          onDone={(to, inv) => {
            setInviteFor(null);
            setCreated({ to, inv });
            qc.invalidateQueries({ queryKey: ['op-orgs'] });
          }}
        />
      )}
    </div>
  );
}
