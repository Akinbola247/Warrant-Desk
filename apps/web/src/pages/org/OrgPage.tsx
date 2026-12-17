import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { useMe, useOrg } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { ago, dateTime } from '../../lib/format';
import { Avatar, Banner, Country, Dialog, Empty, ErrorNote, Field, Icon, type Invitation, InvitationResult, Loading, Note, PageHead, Spinner, Tag, useAction, useToast } from '../../ui/kit';
import { KIND_LABEL as WS_KIND } from '../../lib/workspace';
import { BusinessForm, LegalNameEditor, VerificationSummary } from '../../ui/verify';
import { AccountCard } from '../me/Home';
import { AccountAccess } from './AccountAccess';

const KIND_NOTE: Record<string, string> = {
  business: 'A business pays and gets paid in confidential USDC from its own account, after business verification.',
  authority: 'Your authority files warrants from its own account. Custodians must accredit that account before it can file.',
  custodian: 'Your organization holds one share of the auditor key. Its account votes on warrants and proposals; its node computes disclosures.',
  operator: 'The operator onboards parties, runs the services and proposes governance changes. It cannot approve a warrant or open a balance.',
};
const ROLE_HELP: Record<string, string> = {
  owner: 'Full control, including members',
  admin: 'Manages members and settings',
  officer: 'Acts for the organization',
  member: 'Can view',
};

function nameHelp(kind: string, locked: boolean) {
  if (kind === 'business') return locked ? 'This business is verified, so its legal name can no longer be changed.' : 'Owners and admins can change this until the business is verified.';
  if (kind === 'authority') return locked ? 'This authority is accredited, so its legal name can no longer be changed.' : 'Owners and admins can change this until the authority is accredited.';
  if (kind === 'custodian') return locked ? 'This organization is seated, so its legal name can no longer be changed.' : 'Owners and admins can change this until the organization is seated.';
  return 'Owners and admins can change this name.';
}

function Sec({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="form-sec">
      <div className="intro"><h4>{title}</h4><p>{sub}</p></div>
      <div className="stack" style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

export default function OrgPage() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const detail = useOrg(ctx?.org.id ?? '');
  const [toast, say] = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'officer' | 'member'>('officer');
  const [inviting, setInviting] = useState(false);
  const [kyb, setKyb] = useState(false);
  const personallyVerified = useMe().data?.verification.status === 'approved';

  const createAccount = useAction(async () => {
    await api(`/orgs/${ctx!.org.id}/account`, {});
    await Promise.all([qc.invalidateQueries({ queryKey: ['me'] }), qc.invalidateQueries({ queryKey: ['org', ctx!.org.id] })]);
    say('Organization account created');
  });
  const [created, setCreated] = useState<{ to: string; inv: Invitation } | null>(null);
  const invite = useAction(async () => {
    const inv = await api<Invitation>(`/orgs/${ctx!.org.id}/invitations`, { email: email.trim(), role });
    setCreated({ to: email.trim(), inv });
    setEmail('');
    setInviting(false);
    await qc.invalidateQueries({ queryKey: ['org', ctx!.org.id] });
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (detail.isLoading) return <Loading />;
  if (detail.error) return <ErrorNote error={detail.error} />;
  const d = detail.data!;
  const o = d.organization;
  const account = ctx.account;
  const pendingInv = d.invitations.filter((i) => !i.accepted_at && new Date(i.expires_at) >= new Date());

  return (
    <div className="stack-l">
      {toast}
      <PageHead
        title="Organization settings"
        meta={<Tag tone={o.status === 'active' ? 'ok' : 'warn'}>{o.status[0].toUpperCase() + o.status.slice(1).replace(/_/g, ' ')}</Tag>}
        sub={<>{o.legal_name} · {WS_KIND[o.kind as keyof typeof WS_KIND] ?? o.kind} · <Country code={o.country} /> · you are {ctx.org.role}</>}
      />
      {!account && <Banner tone="brand" icon="wallet" title="Create the organization’s account" action={ctx.isAdmin ? <button className="btn pri" onClick={() => createAccount.run()} disabled={createAccount.busy}>{createAccount.busy && <Spinner />}{createAccount.busy ? 'Creating on Stellar…' : 'Create account'}</button> : undefined}>
        {ctx.isAdmin ? 'The organization acts on Stellar from its own smart account, controlled by your passkey. Once it is live, open its wallet and confirm your passkey to turn on private payments. The operator pays the network fees.' : 'An owner or admin creates it.'}
        <ErrorNote error={createAccount.error} />
      </Banner>}

      <section className="card">
        <Sec title="Profile" sub={KIND_NOTE[o.kind] ?? ''}>
          <dl className="kv">
            <dt>Legal name</dt>
            <dd>
              <LegalNameEditor
                id="org-legal-name"
                value={o.legal_name}
                canEdit={ctx.isAdmin}
                locked={d.nameLocked}
                help={nameHelp(o.kind, d.nameLocked)}
                onSave={async (legalName) => {
                  await api(`/orgs/${o.id}/name`, { legalName }, 'PUT');
                  await Promise.all([qc.invalidateQueries({ queryKey: ['org', o.id] }), qc.invalidateQueries({ queryKey: ['me'] })]);
                  say('Legal name updated');
                }}
              />
            </dd>
            <dt>Kind</dt><dd>{WS_KIND[o.kind as keyof typeof WS_KIND] ?? o.kind}{o.authority_kind && ` · ${o.authority_kind.replace(/_/g, ' ')}`}</dd>
            <dt>Country</dt><dd><Country code={o.country} /></dd>
          </dl>
        </Sec>

        <Sec title="Account on Stellar" sub="A smart account created by one officer’s passkey, who can let other officers sign too. It signs every action the organization takes on-chain.">
          {account ? (
            <>
              <AccountCard a={account} title="Organization account" />
              {!ctx.canSign && account.status === 'deployed' && <Note tone="warn">You cannot sign for this account yet. The officer who created it can give you access below.</Note>}
            </>
          ) : <span className="small muted">Not created yet.</span>}
        </Sec>

        {o.kind === 'business' && (
          <Sec title="Business verification" sub="The operator’s compliance desk checks your registration against the official register. The person submitting must have verified their own identity.">
            <VerificationSummary v={d.verification} />
            {d.verification.status === 'pending' && <Note tone="info" icon="clock">Under review by the operator’s compliance desk.</Note>}
            {d.verification.business && <span className="small muted">{d.verification.business.registry} · <span className="mono">{d.verification.business.registrationNumber}</span></span>}
            {ctx.isAdmin && !personallyVerified && <Note tone="warn">Verify your own identity before submitting. <Link to="/verify">Verify now</Link></Note>}
            {kyb ? (
              <BusinessForm orgId={o.id} initial={d.verification.business} onDone={() => setKyb(false)} />
            ) : ctx.isAdmin && (d.verification.status === 'not_started' || d.verification.status === 'retry') && (
              <div><button className="btn pri" disabled={!personallyVerified} onClick={() => setKyb(true)}>{d.verification.status === 'retry' ? 'Correct and resubmit' : 'Submit registration'}</button></div>
            )}
          </Sec>
        )}
        {o.kind === 'custodian' && (
          <Sec title="Node" sub="Holds your share of the auditor key. Activate the node prepared for this organization.">
            {o.node_address ? (
              <dl className="kv"><dt>Address</dt><dd className="mono break">{o.node_address}</dd><dt>URL</dt><dd>{o.node_url}</dd></dl>
            ) : <span className="small muted">No node activated yet.</span>}
            <div><Link className="btn sec" to={`/org/${o.id}/node`}>Manage node <Icon name="arrow" size={14} /></Link></div>
          </Sec>
        )}
        {o.kind === 'authority' && (
          <Sec title="Accreditation" sub="The operator proposes your accreditation; two of three custodians must approve. The result is on the public list of authorities.">
            <div className="row-s"><Link className="btn sec" to={`/org/${o.id}/warrants`}>See accreditation status <Icon name="arrow" size={14} /></Link><Link className="btn ghost" to="/public/authorities">Public list</Link></div>
          </Sec>
        )}
      </section>

      {account?.status === 'deployed' && <AccountAccess ctx={ctx} say={say} />}

      <section className="card">
        <div className="card-h">
          <div className="grow"><h3>Members</h3><p>{d.members.length} member{d.members.length === 1 ? '' : 's'}{pendingInv.length ? ` · ${pendingInv.length} invitation${pendingInv.length === 1 ? '' : 's'} pending` : ''}</p></div>
          {ctx.isAdmin && <button className="btn sm pri" onClick={() => setInviting(true)}><Icon name="userPlus" size={14} />Invite</button>}
        </div>
        {created && <div className="card-b" style={{ paddingBottom: 0 }}><InvitationResult to={created.to} inv={created.inv} onClose={() => setCreated(null)} /></div>}
        <div className="scroll-x">
          <table className="t">
            <thead><tr><th>Person</th><th>Role</th><th className="right">Joined</th></tr></thead>
            <tbody>
              {d.members.map((m) => (
                <tr key={m.id}>
                  <th><span className="row-s" style={{ flexWrap: 'nowrap' }}><Avatar name={m.name} size="sm" /><span>{m.name}<span className="sub">{m.email}</span></span></span></th>
                  <td><Tag tone={m.role === 'owner' ? 'info' : 'mut'}>{m.role[0].toUpperCase() + m.role.slice(1)}</Tag><span className="sub">{ROLE_HELP[m.role]}</span></td>
                  <td className="right small muted nowrap" title={dateTime(m.created_at)}>{ago(m.created_at)}</td>
                </tr>
              ))}
              {ctx.isAdmin && d.invitations.filter((i) => !i.accepted_at).map((i) => {
                const expired = new Date(i.expires_at) < new Date();
                return (
                  <tr key={i.id}>
                    <th><span className="row-s" style={{ flexWrap: 'nowrap' }}><span className="ic-tile sm"><Icon name="mail" size={14} /></span><span>{i.email}<span className="sub">Invited {ago(i.created_at)}</span></span></span></th>
                    <td><Tag tone="mut">{i.role[0].toUpperCase() + i.role.slice(1)}</Tag></td>
                    <td className="right">{expired ? <Tag>Expired</Tag> : <Tag tone="warn" icon="clock">Pending</Tag>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {inviting && (
        <Dialog
          title={`Invite someone to ${o.legal_name}`}
          sub="They receive an email with a link, then create a passkey."
          icon="userPlus"
          onClose={() => setInviting(false)}
          footer={<><button className="btn sec" onClick={() => setInviting(false)}>Cancel</button><button className="btn pri" form="org-invite" disabled={invite.busy || !/^\S+@\S+\.\S+$/.test(email.trim())}>{invite.busy && <Spinner />}Send invitation</button></>}
        >
          <form
            id="org-invite"
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              invite.run();
            }}
          >
            <Field label="Email" htmlFor="inv-email"><input id="inv-email" className="in" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></Field>
            <Field label="Role" htmlFor="inv-role">
              <div className="stack-s">
                {(['admin', 'officer', 'member'] as const).map((r) => (
                  <label key={r} className="choice">
                    <input type="radio" name="inv-role" checked={role === r} onChange={() => setRole(r)} />
                    <span><b>{r[0].toUpperCase() + r.slice(1)}</b><span className="xs muted" style={{ display: 'block' }}>{ROLE_HELP[r]}</span></span>
                  </label>
                ))}
              </div>
            </Field>
            <ErrorNote error={invite.error} />
          </form>
        </Dialog>
      )}
    </div>
  );
}
