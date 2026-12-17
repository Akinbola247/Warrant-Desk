import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, type OrgKind, type SignUpStart, api, finishSignUp, signIn, startSignUp } from '../../lib/client';
import { useMe } from '../../lib/queries';
import { KIND_LABEL } from '../../lib/workspace';
import { AuthFrame, useSignOut } from '../../ui/shell';
import { Btn, ErrorNote, Failed, Icon, Loading, Note, TextField, onSubmit, toast, useAction } from '../../ui/kit';

interface Invitation {
  email: string;
  role: string;
  organization: { name: string; kind: OrgKind; country: string };
  expired: boolean;
  accepted: boolean;
  hasAccount: boolean;
}

const an = (role: string) => `${/^[aeiou]/.test(role) ? 'an' : 'a'} ${role}`;

/** What a role lets someone do, in the kind of organization they are joining. */
function roleMeaning(role: string, kind: OrgKind, name: string): string {
  const act = { business: `run payroll and payments for ${name}`, authority: `file warrants for ${name}`, custodian: `vote for ${name}`, operator: `work for ${name}` }[kind];
  switch (role) {
    case 'owner': return `As the owner you look after ${name}: its people, its settings and its account. Whoever creates the account becomes its first signer.`;
    case 'admin': return `As an admin you can manage the people and settings of ${name}. To ${act}, you also need signing access.`;
    case 'officer': return `As an officer you can ${act}, once you are given signing access. You cannot change its settings or its people.`;
    default: return `As a member you can look at ${name}, but not act for it or see its balance.`;
  }
}

export default function Join() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const leave = useSignOut();
  const inv = useQuery({ queryKey: ['invitation', token], queryFn: () => api<Invitation>(`/invitations/${token}`), retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500) });
  const [name, setName] = useState('');
  const [begun, setBegun] = useState<SignUpStart | null>(null);

  const arrive = async (orgId: string | undefined) => {
    await qc.invalidateQueries({ queryKey: ['me'] });
    nav(orgId ? `/org/${orgId}` : '/home', { replace: true });
    toast(`You joined ${inv.data!.organization.name} as ${an(inv.data!.role)}`);
  };
  const join = async () => arrive((await api<{ orgId: string }>(`/invitations/${token}/accept`, {})).orgId);
  const accept = useAction(join);
  // The invitation names the person, so their passkey is asked for directly.
  const login = useAction(async () => {
    await signIn({ email: inv.data!.email });
    await join();
  });
  const create = useAction(async () => {
    const start = begun && begun.name === name.trim() ? begun : await startSignUp({ name: name.trim(), invitation: token });
    setBegun(start);
    await finishSignUp(start);
    // Signing up with an invitation joins the organization; find which one it was.
    const m = await api<{ organizations: { id: string; legal_name: string; kind: string }[] }>('/me');
    const { organization: o } = inv.data!;
    await arrive((m.organizations.find((x) => x.legal_name === o.name && x.kind === o.kind) ?? m.organizations[0])?.id);
  });
  const frame = (body: React.ReactNode) => <AuthFrame aside="What Warrant Desk does">{body}</AuthFrame>;

  if (inv.isPending || me.isLoading) return frame(<Loading lines={5} big />);
  if (inv.error) {
    return frame(inv.error instanceof ApiError && inv.error.status < 500
      ? <><h1>We don’t recognize this link</h1><p className="sub">It may have been cut short when it was copied. Open the link in the original email, or ask for a new invitation.</p><Btn kind="pri" to="/signin">Sign in</Btn></>
      : <Failed what="Your invitation could not be loaded" retry={() => inv.refetch()} />);
  }
  const i = inv.data;
  const org = i.organization;
  if (i.accepted) return frame(<><h1>This invitation was already accepted</h1><p className="sub">If that was you, sign in to open {org.name}.</p>{me.data ? <Btn kind="pri" to="/home">Open your account</Btn> : <Btn kind="pri" to="/signin">Sign in</Btn>}</>);
  if (i.expired) return frame(<><h1>This invitation has expired</h1><p className="sub">Invitations last 14 days. Ask the person who invited you to {org.name} to send a new one.</p><Btn kind="pri" to={me.data ? '/home' : '/signin'}>{me.data ? 'Open your account' : 'Sign in'}</Btn></>);
  const other = me.data && me.data.user.email.toLowerCase() !== i.email.toLowerCase();

  return frame(
    <>
      <h1>Join {org.name}</h1>
      <div className="invite"><span className="ri brand"><Icon name="org" size={20} /></span><div><b>{org.name}</b><span>{KIND_LABEL[org.kind]}. You are invited as <strong>{an(i.role)}</strong></span></div></div>
      <p className="sub">{roleMeaning(i.role, org.kind, org.name)}</p>
      {other ? (
        <>
          <Note tone="warn" title={`You are signed in as ${me.data!.user.name}`}>This invitation is for {i.email}. Sign out, then join from this page.</Note>
          <Btn kind="pri" onClick={() => leave(`/join/${token}`)}>Sign out</Btn>
        </>
      ) : me.data ? (
        <><ErrorNote error={accept.error} /><Btn kind="pri" wide busy={accept.busy} onClick={() => accept.run()}>{accept.busy ? 'Joining…' : `Join as ${me.data.user.name}`}</Btn></>
      ) : i.hasAccount ? (
        <><p className="alt">{i.email} already has an account.</p><ErrorNote error={login.error} /><Btn kind="pri" wide icon="finger" busy={login.busy} onClick={() => login.run()}>{login.busy ? 'Waiting for your device…' : 'Sign in and join'}</Btn></>
      ) : (
        <form onSubmit={onSubmit(() => create.run())}>
          <TextField label="Your full legal name" help="As on your passport or ID card. Your email is already confirmed by this invitation." autoComplete="name" value={name} onChange={setName} required autoFocus />
          <ErrorNote error={create.error} />
          <Btn kind="pri" wide icon="finger" submit busy={create.busy} disabled={name.trim().length < 2}>{create.busy ? 'Creating your account…' : 'Create passkey and join'}</Btn>
          <p className="fine">A passkey is your device’s fingerprint, face or screen lock. It replaces a password. Save it to your phone or computer account, because nobody can reset it for you.</p>
        </form>
      )}
    </>,
  );
}
