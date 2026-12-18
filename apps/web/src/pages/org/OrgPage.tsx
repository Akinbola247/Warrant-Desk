import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName, theCountry } from '../../lib/countries';
import { date, dateTime, plural } from '../../lib/format';
import { type OrgDetail, useOrg } from '../../lib/queries';
import { type OrgContext, useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { KIND_LABEL as WS_KIND } from '../../lib/workspace';
import { ApprovalTrack, useAllowed, useApproval } from '../../ui/approval';
import { AddrFull, Await, Btn, Dialog, ErrorNote, Head, type Invitation, InvitationResult, KV, Lnk, Note, Sec, Table, Tabs, Tag, Term, TextField, TxLink, Options, onSubmit, useAction } from '../../ui/kit';
import { AccountState } from '../../ui/money';
import { NotFound } from '../../ui/shell';
import { Papers } from '../../ui/documents';
import { BusinessForm, LegalNameDialog } from '../../ui/verify';
import { KIND_LABEL } from '../../ui/warrant';
import { AccountAccess } from './AccountAccess';
import { CreateAccount } from './CreateAccount';

export const ROLE: Record<string, string> = {
  owner: 'Everything, including people and settings',
  admin: 'Manages people and settings',
  officer: 'Acts for the organization',
  member: 'Can look, cannot act',
};
export const roleName = (r: string) => r[0].toUpperCase() + r.slice(1);

const LOCKED: Record<string, string> = { business: 'Locked since verification', authority: 'Locked since approval', custodian: 'Locked since taking a seat' };
const NAME_HELP: Record<string, string> = {
  business: 'Use the name exactly as registered. It cannot be changed after verification.',
  authority: 'Use the official name. It cannot be changed once the authority is approved to file.',
  custodian: 'Use the official name. It cannot be changed once the organization has a seat.',
  operator: 'Use the official name.',
};

function Details({ ctx, d }: { ctx: OrgContext; d: OrgDetail }) {
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const o = d.organization;
  const business = o.kind === 'business';
  return (
    <>
      <KV rows={[
        ['Legal name', <>{o.legal_name} {d.nameLocked ? <span className="fine-i">{LOCKED[o.kind] ?? 'Locked'}</span> : ctx.isAdmin && <Btn sm icon="edit" onClick={() => setRenaming(true)}>Correct it</Btn>}</>],
        ['Kind', <>{WS_KIND[ctx.org.kind]}{o.authority_kind && `. ${KIND_LABEL[o.authority_kind as keyof typeof KIND_LABEL] ?? o.authority_kind}`}</>],
        ['Country', countryName(o.country)],
        ['Your role', roleName(ctx.org.role)],
        (o.status === 'suspended' || o.status === 'closed') && ['Status', <Tag tone="warn">{roleName(o.status)}</Tag>],
        o.kind === 'custodian' && ['Node', o.node_address ? <>Switched on. <Lnk to={`/org/${o.id}/node`}>See its health</Lnk></> : <>Not switched on yet. <Lnk to={`/org/${o.id}/node`}>Set it up</Lnk></>],
      ]} />
      <Sec title="Account" right={<AccountState status={ctx.account!.status} />}>
        <AddrFull value={ctx.account!.address} what="organization account address" />
        <p className="fine">This is the organization’s public identity on <Term k="stellar">Stellar</Term>. {business ? 'Other Warrant Desk accounts can pay it.' : 'Everything it signs appears under this address.'} <TxLink tx={ctx.account!.deploy_tx}>See when it was created</TxLink></p>
      </Sec>
      {renaming && (
        <LegalNameDialog
          value={o.legal_name} help={NAME_HELP[o.kind] ?? ''} onClose={() => setRenaming(false)}
          onSave={async (legalName) => {
            await api(`/orgs/${o.id}/name`, { legalName }, 'PUT');
            await Promise.all([qc.invalidateQueries({ queryKey: ['org', o.id] }), qc.invalidateQueries({ queryKey: ['me'] })]);
          }}
        />
      )}
    </>
  );
}

function Verification({ ctx, d }: { ctx: OrgContext; d: OrgDetail }) {
  const v = d.verification;
  const me = ctx.me.verification.status === 'approved';
  const b = v.business;
  const facts = b && <><KV rows={[['Registration number', b.registrationNumber], ['Official register', b.registry], ['Registered address', b.address], b.website ? ['Website', b.website] : null, v.country ? ['Country', countryName(v.country)] : null, v.onchain_tx ? ['Recorded on Stellar', <>{v.onchain_at && `${date(v.onchain_at)}. `}<TxLink tx={v.onchain_tx} /></>] : null]} />{ctx.org.role !== 'member' && <Sec title="Papers you sent"><Papers kind="business" orgId={ctx.org.id} readers empty={<p>None. You sent the details only.</p>} /></Sec>}</>;
  if (v.status === 'approved') return <><Note tone="ok" title={`${d.organization.legal_name} is verified`}>Payroll is open and there is no monthly limit on moving money in or out.</Note>{facts}</>;
  if (v.status === 'pending') return <><Note tone="info" title="Warrant Desk is checking your details">You don’t need to do anything. We will email you with the result.</Note>{facts}</>;
  if (v.status === 'rejected' || v.status === 'on_hold') return <><Note tone="warn" title="Warrant Desk could not verify this business">{v.reason ?? 'We will email you with the next step.'}</Note>{facts}</>;
  return (
    <>
      {v.status === 'retry' && <Note tone="warn" title="One correction is needed">{v.reason ? `Warrant Desk wrote: “${v.reason}”` : 'Check the details and send them again.'}</Note>}
      <p>Needed for payroll, and it removes the monthly limit on moving money in and out. Approved authorities in the country it is registered in can then file warrants about its account.</p>
      {!ctx.isAdmin ? <Note title="An owner or admin sends the details">You can see the result here.</Note> : (
        <>
          {!me && <Note tone="warn" title="Verify your own identity first" action={<Btn sm kind="pri" to="/verify">Verify</Btn>}>The person who sends the business details must be verified. It takes about 2 minutes.</Note>}
          <BusinessForm orgId={ctx.org.id} initial={b} disabled={!me} />
        </>
      )}
    </>
  );
}

function Approval({ ctx }: { ctx: OrgContext }) {
  const a = useApproval(ctx.account?.address);
  const { rule } = useAllowed(a.requester);
  return (
    <>
      {a.requester?.status === 'suspended' && <Note tone="bad" title="Your authority is suspended">{a.requester.suspension ? `Reason on the public record: “${a.requester.suspension}”. ` : ''}You cannot file or open records. Filing again needs a new vote by the custodians.</Note>}
      <ApprovalTrack hasAccount={Boolean(ctx.account)} pending={a.pending} approved={a.requester} />
      {a.requester ? (
        <KV rows={[
          ['Kind of authority', KIND_LABEL[a.requester.kind]],
          ['Can file about', `Accounts verified in ${theCountry(a.requester.country)}, and accounts that are not verified`],
          ['Approved on', date(a.requester.accreditedAt)],
          rule ? ['Longest period', plural(rule.max_window_days, 'day')] : ['Rules', 'None are in force for this country yet, so nothing can be filed'],
          rule && ['Longest delayed notice', rule.max_embargo_days ? plural(rule.max_embargo_days, 'day') : 'Not allowed. The holder is told when you file'],
          rule && ['An approval lasts', plural(rule.expiry_days, 'day')],
        ]} />
      ) : <p>{a.pending ? 'You don’t need to do anything right now. The custodians are voting.' : 'Add your authority’s papers below. Warrant Desk checks them and proposes your authority, and the custodians vote.'}</p>}
      {ctx.org.role !== 'member' && (
        <Sec title="Your authority’s papers" sub="For example the law or order that set it up, and a letter that says who may file for it.">
          <Note tone="info" title="Who can open these">Warrant Desk’s staff now, and the custodians once your authority is proposed to them. The public sees only a fingerprint.</Note>
          <Papers kind="authority" orgId={ctx.org.id} canAdd={ctx.isAdmin} addLabel="Add a paper" empty={<p>{ctx.isAdmin ? 'No papers yet.' : 'No papers yet. An owner or admin adds them.'}</p>} />
        </Sec>
      )}
      <p className="fine"><Lnk to="/public/rules">Read the rules for every country</Lnk></p>
    </>
  );
}

const INVITE_ROLES = ['officer', 'admin', 'member'] as const;

function People({ ctx, d }: { ctx: OrgContext; d: OrgDetail }) {
  const qc = useQueryClient();
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<(typeof INVITE_ROLES)[number]>('officer');
  const [sent, setSent] = useState<{ to: string; inv: Invitation } | null>(null);
  const invite = useAction(async () => {
    const to = email.trim();
    const inv = await api<Invitation>(`/orgs/${ctx.org.id}/invitations`, { email: to, role });
    setSent({ to, inv });
    setEmail('');
    await qc.invalidateQueries({ queryKey: ['org', ctx.org.id] });
  });
  const close = () => { setInviting(false); setSent(null); invite.setError(null); };
  const open = d.invitations.filter((i) => !i.accepted_at);
  const valid = /^\S+@\S+\.\S+$/.test(email.trim());
  return (
    <>
      <Table cols={['Person', 'Role', 'What that allows', 'Joined']} rows={d.members.map((m) => ({ key: m.id, cells: [<><b>{m.name}</b>{m.id === ctx.me.user.id && ' (you)'}<span className="under">{m.email}</span></>, roleName(m.role), ROLE[m.role], date(m.created_at)] }))} />
      {ctx.isAdmin && open.length > 0 && (
        <Sec title="Invitations">
          <Table cols={['Email', 'Role', 'Sent', 'Status']} rows={open.map((i) => ({ key: i.id, cells: [i.email, roleName(i.role), dateTime(i.created_at), new Date(i.expires_at) < new Date() ? <Tag>Expired</Tag> : <Tag tone="info">Open until {date(i.expires_at)}</Tag>] }))} />
        </Sec>
      )}
      {ctx.isAdmin ? <div className="acts" data-tour="invite"><Btn icon="plus" onClick={() => setInviting(true)}>Invite someone</Btn></div> : <p className="fine">Owners and admins can invite people.</p>}
      {inviting && (
        <Dialog
          title={sent ? 'Invitation created' : 'Invite someone'} onClose={close} busy={invite.busy}
          footer={sent ? <><Btn onClick={() => setSent(null)}>Invite another</Btn><Btn kind="pri" onClick={close}>Done</Btn></> : <><Btn onClick={close} disabled={invite.busy}>Cancel</Btn><Btn kind="pri" submit="invite" busy={invite.busy} disabled={!valid}>Send invitation</Btn></>}
        >
          {sent ? <InvitationResult to={sent.to} inv={sent.inv} /> : (
            <form id="invite" onSubmit={onSubmit(() => valid && invite.run())}>
              <TextField label="Email" type="email" placeholder="name@company.com" help="The invitation works only for this email, for 14 days." value={email} onChange={setEmail} required />
              <p className="lbl">Role</p>
              <Options label="Role" value={role} onChange={setRole} options={INVITE_ROLES.map((r) => [r, roleName(r), ROLE[r]])} />
              {role !== 'member' && <Note tone="info" title="A role does not let someone sign">After they join, the person who created the account gives signing access separately.</Note>}
              <ErrorNote error={invite.error} />
            </form>
          )}
        </Dialog>
      )}
    </>
  );
}

const TABS = ['details', 'verify', 'people', 'signing'] as const;

export default function OrgPage() {
  const ctx = useOrgContext();
  const detail = useOrg(ctx?.org.id ?? '');
  const [picked, setTab] = useTab(TABS, 'details');
  if (!ctx) return <NotFound />;
  const kind = ctx.org.kind;
  const second = kind === 'business' ? 'Verification' : kind === 'authority' ? 'Approval to file' : null;
  const tab = picked === 'verify' && !second ? 'details' : picked;
  const needsAccount = !ctx.account && (tab === 'details' || tab === 'signing');
  return (
    <>
      <Head title="Organization" sub={ctx.org.legal_name} />
      <Tabs value={tab} onChange={setTab} tabs={[['details', 'Details'], ...(second ? [['verify', second] as ['verify', string]] : []), ['people', 'People'], ['signing', 'Signing']]} />
      <Await q={detail} what="The organization could not be loaded" lines={6}>
        {(d) => (
          <>
            {needsAccount ? <CreateAccount ctx={ctx} />
              : tab === 'details' ? <Details ctx={ctx} d={d} />
                : tab === 'verify' ? (kind === 'business' ? <Verification ctx={ctx} d={d} /> : <Approval ctx={ctx} />)
                  : tab === 'people' ? <People ctx={ctx} d={d} />
                    : ctx.account!.status === 'deployed' ? <AccountAccess ctx={ctx} /> : <Note tone="info" title="The account is being created">You can choose who signs in about a minute.</Note>}
          </>
        )}
      </Await>
    </>
  );
}
