import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, signIn, signUp } from '../../lib/client';
import { useMe } from '../../lib/queries';
import type { Workspace } from '../../lib/workspace';
import { AuthFrame, WsMark } from '../../ui/shell';
import { Country, ErrorNote, Field, Icon, Loading, Note, Spinner, useAction } from '../../ui/kit';

interface Invitation {
  email: string;
  role: string;
  organization: { name: string; kind: string; country: string };
  expired: boolean;
  accepted: boolean;
  hasAccount: boolean;
}

const KIND: Record<string, string> = {
  business: 'Business',
  authority: 'Authority',
  custodian: 'Custodian of the auditor key',
  operator: 'Operator of this Warrant Desk',
};

export default function Join() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const inv = useQuery({ queryKey: ['invitation', token], queryFn: () => api<Invitation>(`/invitations/${token}`), retry: false });
  const [name, setName] = useState('');

  const accept = useAction(async () => {
    const r = await api<{ orgId: string }>(`/invitations/${token}/accept`, {});
    await qc.invalidateQueries({ queryKey: ['me'] });
    nav(`/org/${r.orgId}`, { replace: true });
  });
  const create = useAction(async () => {
    await signUp({ name: name.trim(), invitation: token });
    await qc.invalidateQueries({ queryKey: ['me'] });
    nav('/home', { replace: true });
  });
  // The invitation names the person, so their passkey is asked for directly.
  const login = useAction(async () => {
    await signIn({ email: inv.data!.email });
    await qc.invalidateQueries({ queryKey: ['me'] });
  });

  if (inv.isLoading || me.isLoading) return <AuthFrame><Loading what="Reading your invitation" /></AuthFrame>;
  if (inv.error) return <AuthFrame><h1>Invitation not found</h1><ErrorNote error={inv.error} /><p className="small muted">Ask whoever invited you to send a new one.</p></AuthFrame>;
  const i = inv.data!;
  const signedInAsOther = me.data && me.data.user.email.toLowerCase() !== i.email.toLowerCase();

  return (
    <AuthFrame>
      <div>
        <h1>Join {i.organization.name}</h1>
        <p className="lead">You are invited as <b>{i.role}</b>. The invitation is for <b>{i.email}</b>.</p>
      </div>
      <div className="card card-p row" style={{ gap: 12, flexWrap: 'nowrap' }}>
        <WsMark ws={i.organization.kind as Workspace['kind']} name={i.organization.name} />
        <div style={{ minWidth: 0 }}>
          <b>{i.organization.name}</b>
          <div className="small muted">{KIND[i.organization.kind] ?? i.organization.kind} · <Country code={i.organization.country} /></div>
        </div>
      </div>
      {i.accepted ? (
        <Note tone="ok" title="Already accepted">This invitation has been used. <Link to="/signin">Sign in</Link> to continue.</Note>
      ) : i.expired ? (
        <Note tone="warn" title="This invitation has expired">Ask whoever invited you to send a new one.</Note>
      ) : signedInAsOther ? (
        <Note tone="warn" title="You are signed in as someone else">You are signed in as {me.data!.user.email}. Sign out and open this link again as {i.email}.</Note>
      ) : me.data ? (
        <>
          <button className="btn pri lg block" onClick={() => accept.run()} disabled={accept.busy}>{accept.busy && <Spinner />}{accept.busy ? 'Joining…' : `Join ${i.organization.name}`}</button>
          <ErrorNote error={accept.error} />
        </>
      ) : i.hasAccount ? (
        <>
          <Note tone="info">You already have a Warrant Desk account. Sign in with your passkey, then accept.</Note>
          <button className="btn pri lg block" onClick={() => login.run()} disabled={login.busy}>
            {login.busy ? <Spinner /> : <Icon name="fingerprint" size={18} />}{login.busy ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
          </button>
          <ErrorNote error={login.error} />
        </>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            create.run();
          }}
        >
          <Field label="Your full legal name" htmlFor="name" help="As on your identity document.">
            <input id="name" className="in" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoFocus />
          </Field>
          <div className="passkey-hint">
            <Icon name="fingerprint" size={16} />
            <span>Your device asks to create a passkey for Warrant Desk. The invitation confirms your email, so no code is needed.</span>
          </div>
          <button className="btn pri lg block" disabled={create.busy || name.trim().length < 2}>
            {create.busy ? <Spinner /> : <Icon name="fingerprint" size={18} />}{create.busy ? 'Creating your passkey…' : 'Create passkey and join'}
          </button>
          <ErrorNote error={create.error} />
        </form>
      )}
    </AuthFrame>
  );
}
