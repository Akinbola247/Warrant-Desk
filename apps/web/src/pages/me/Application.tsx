import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AUTHORITY_KINDS, type ApplicationEvent, type ApplicationInput, type ApplicationKind, type AuthorityKind, EDITABLE, type MyApplication, STATUS,
  authorityKindName, createApplication, sendApplication, updateApplication, useMyApplication, withdrawApplication,
} from '../../lib/applications';
import type { Me } from '../../lib/client';
import { countryName } from '../../lib/countries';
import { useDocuments } from '../../lib/documents';
import { date, dateTime } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { Papers } from '../../ui/documents';
import { AreaField, Btn, Check, CountryField, Dialog, ErrorNote, Failed, Head, KV, Loading, Note, Options, Sec, SelectField, Tag, TextField, Track, type TrackStep, onSubmit, toast, useAction } from '../../ui/kit';

const withScheme = (v: string) => (v.trim() && !/^https?:\/\//i.test(v.trim()) ? `https://${v.trim()}` : v.trim());
const emailOk = (v: string) => !v.trim() || /^\S+@\S+\.\S+$/.test(v.trim());
const article = (k: ApplicationKind) => (k === 'authority' ? 'an authority' : 'a custodian');

function Withdraw({ a, onClose }: { a: MyApplication; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const go = useAction(async () => {
    await withdrawApplication(a.id);
    await qc.invalidateQueries({ queryKey: ['applications'] });
    await qc.invalidateQueries({ queryKey: ['application', a.id] });
    toast('Application withdrawn');
    navigate('/organizations/new');
  });
  return (
    <Dialog title="Withdraw this application?" onClose={onClose} busy={go.busy}
      footer={<><Btn onClick={onClose} disabled={go.busy}>Keep it</Btn><Btn kind="dng" onClick={() => go.run()} busy={go.busy}>Withdraw</Btn></>}>
      <p>{a.legalName} will not be added, and its papers are deleted. You can apply again later.</p>
      <ErrorNote error={go.error} />
    </Dialog>
  );
}

/** A new application, a draft, or one Warrant Desk sent back for a correction. */
function ApplicationForm({ a, me, initialKind }: { a?: MyApplication; me: Me; initialKind: ApplicationKind }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [kind, setKind] = useState<ApplicationKind>(a?.kind ?? initialKind);
  const [legalName, setLegalName] = useState(a?.legalName ?? '');
  const [country, setCountry] = useState(a?.country ?? '');
  const [authorityKind, setAuthorityKind] = useState<AuthorityKind | ''>(a?.authorityKind ?? '');
  const [registration, setRegistration] = useState(a?.registrationNumber ?? '');
  const [website, setWebsite] = useState(a?.website ?? '');
  const [independent, setIndependent] = useState<'yes' | 'no' | null>(a?.independent == null ? null : a.independent ? 'yes' : 'no');
  const [why, setWhy] = useState(a?.independenceNote ?? '');
  const [position, setPosition] = useState(a?.position ?? '');
  const [workEmail, setWorkEmail] = useState(a?.workEmail ?? '');
  const [declared, setDeclared] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const papers = useDocuments({ kind, orgId: a?.orgId ?? undefined }, Boolean(a?.orgId)).data ?? [];
  const verified = me.verification.status === 'approved';

  const input = (): ApplicationInput => ({
    kind,
    legalName: legalName.trim(),
    country,
    ...(kind === 'authority' ? { authorityKind: authorityKind as AuthorityKind } : { registrationNumber: registration.trim(), independent: independent === 'yes', independenceNote: independent === 'yes' ? why.trim() : undefined }),
    website: withScheme(website),
    position: position.trim(),
    workEmail: workEmail.trim(),
  });
  const missing = [
    legalName.trim().length < 2 && 'the legal name',
    !country && 'the country',
    kind === 'authority' && !authorityKind && 'what kind of authority it is',
    kind === 'custodian' && !independent && 'whether it is independent',
    kind === 'custodian' && independent === 'yes' && !why.trim() && 'how you know it is independent',
    position.trim().length < 2 && 'your position',
    !emailOk(workEmail) && 'a work email that looks right',
  ].filter(Boolean) as string[];

  const refresh = async (id: string) => {
    await qc.invalidateQueries({ queryKey: ['applications'] });
    await qc.invalidateQueries({ queryKey: ['application', id] });
  };
  const save = useAction(async () => {
    if (!a) {
      const { id } = await createApplication(input());
      await refresh(id);
      toast('Saved. Now add the papers');
      navigate(`/applications/${id}`, { replace: true });
      return;
    }
    await updateApplication(a.id, input());
    await refresh(a.id);
    toast('Saved');
  });
  const send = useAction(async () => {
    await updateApplication(a!.id, input());
    await sendApplication(a!.id);
    await refresh(a!.id);
    toast(a!.status === 'correction' ? 'Sent again to Warrant Desk' : 'Sent to Warrant Desk');
  });
  const busy = save.busy || send.busy;
  const canSend = Boolean(a) && !missing.length && papers.length > 0 && declared;

  return (
    <>
      <Head back={['Add an organization', '/organizations/new']} title={a ? a.legalName || 'Your application' : 'Apply for an organization'}
        sub="Warrant Desk checks every authority and custodian before it joins. Tell us who you are and send the papers that show it." />
      {a?.status === 'correction' && (
        <Note tone="warn" title="Warrant Desk asks for one correction">“{a.message}” Change what is needed below, then send it again.</Note>
      )}
      {!verified && <Note tone="info" title="Your identity is not verified yet" action={<Btn sm to="/verify">Verify</Btn>}>Warrant Desk sees whether you did when it checks the application. Verifying also removes the monthly limit on your personal account.</Note>}

      {!a && (
        <Options label="Kind of organization" value={kind} onChange={setKind} options={[
          ['authority', 'An authority', 'May file warrants once accredited'],
          ['custodian', 'A custodian', 'Holds a key share and reviews warrants'],
        ]} />
      )}

      <form id="application" onSubmit={onSubmit(() => !missing.length && save.run())}>
        <section className="prop">
          <h3>The organization</h3>
          <TextField label="Legal name" value={legalName} max={120} onChange={setLegalName} autoComplete="organization" />
          <div className="two">
            <CountryField label="Country" value={country} onChange={setCountry} />
            {kind === 'authority'
              ? <SelectField label="What it is" value={authorityKind} onChange={(v) => setAuthorityKind(v as AuthorityKind)} placeholder="Choose one" options={AUTHORITY_KINDS} />
              : <TextField label="Company registration number" optional value={registration} max={64} onChange={setRegistration} />}
          </div>
          <TextField label="Official website" optional help="Warrant Desk uses it to check that the organization exists and how to reach it." value={website} max={200} onChange={setWebsite} placeholder="https://" />
        </section>

        {kind === 'custodian' && (
          <section className="prop">
            <h3>Independence</h3>
            <Options label="Is it independent of Warrant Desk?" value={independent} onChange={setIndependent} options={[
              ['yes', 'Yes, it is independent', 'No shared owners, directors or staff with Warrant Desk'],
              ['no', 'No, it is connected to Warrant Desk', 'At most one of the three seats may be'],
            ]} />
            {independent === 'yes' && <AreaField label="How you know" value={why} max={2000} onChange={setWhy} />}
            <p className="fine">If you get a seat, whether it is independent is published on the public record and cannot be changed later. At least two of the three seats must be independent.</p>
          </section>
        )}

        <section className="prop">
          <h3>You</h3>
          <p className="fine"><b>{me.user.name}</b> {verified ? <Tag tone="ok">Identity verified</Tag> : <Tag>Identity not verified</Tag>} You become the organization's owner.</p>
          <div className="two">
            <TextField label="Your position" value={position} max={120} onChange={setPosition} autoComplete="organization-title" />
            <TextField label="Work email" optional type="email" mode="email" help="At the organization's own domain, if it has one." value={workEmail} max={254} onChange={setWorkEmail} />
          </div>
        </section>
      </form>

      <section className="prop">
        <h3>Papers</h3>
        <p>{kind === 'authority'
          ? 'What gives the organization its legal powers (the law or decree that sets it up), and a letter that lets you act for it.'
          : 'Its certificate of incorporation, and anything that shows its independence, such as a list of owners and directors.'}</p>
        {a?.orgId
          ? <Papers kind={kind} orgId={a.orgId} canAdd addLabel="Add a paper" empty={<p className="fine">No papers yet. Add at least one.</p>} />
          : <Note tone="info" title="Save the details first">Then you can add the papers. They are encrypted in your browser before they leave it.</Note>}
        <p className="fine">Only Warrant Desk's staff can open them.{kind === 'authority' ? ' If approved, the same papers go to the custodians with the proposal to accredit you, so you send them once.' : ''}</p>
      </section>

      <section className="prop">
        <h3>What happens next</h3>
        <ol className="dots-l">
          <li>Warrant Desk checks the application. It emails you, and may ask for one correction.</li>
          <li>Once approved, the organization appears in your account, with you as its owner. No invitation needed.</li>
          <li>{kind === 'authority'
            ? 'You create its account, and Warrant Desk proposes it to the custodians. Two of them must approve before it can file warrants.'
            : 'You create its account and switch on its node, and Warrant Desk offers it a seat when one is open.'}</li>
        </ol>
      </section>

      {a && <Check checked={declared} onChange={setDeclared}>I can act for this organization, and what I have sent is true.</Check>}
      {missing.length > 0 && (legalName || position) && <p className="fine">Still needed: {missing.join(', ')}.</p>}
      {a && !papers.length && <p className="fine">Add at least one paper before sending.</p>}
      <ErrorNote error={save.error ?? send.error} />
      <div className="acts" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        {a && <Btn kind="dng" onClick={() => setWithdrawing(true)} disabled={busy}>Withdraw</Btn>}
        <Btn submit="application" busy={save.busy} disabled={busy || missing.length > 0}>{a ? 'Save' : 'Save and add papers'}</Btn>
        {a && <Btn kind="pri" onClick={() => send.run()} busy={send.busy} disabled={busy || !canSend}>{a.status === 'correction' ? 'Send it again' : 'Send the application'}</Btn>}
      </div>
      {withdrawing && a && <Withdraw a={a} onClose={() => setWithdrawing(false)} />}
    </>
  );
}

function steps(a: MyApplication): TrackStep[] {
  const decided = a.status === 'approved';
  const checks: TrackStep = a.status === 'declined'
    ? { title: 'Warrant Desk checks it', detail: 'Not approved', state: 'bad' }
    : { title: 'Warrant Desk checks it', detail: decided ? `Approved ${a.decidedAt ? date(a.decidedAt) : ''}` : a.status === 'withdrawn' ? 'Withdrawn' : 'Being checked', state: decided ? 'done' : a.status === 'sent' ? 'now' : 'todo' };
  const rest: TrackStep[] = a.kind === 'authority'
    ? [
        { title: 'It is added to your account', detail: 'You create its account', state: decided ? 'now' : 'todo' },
        { title: 'Custodians vote', detail: 'Two of three must approve', state: 'todo' },
        { title: 'It can file warrants', state: 'todo' },
      ]
    : [
        { title: 'It is added to your account', detail: 'You create its account and switch on its node', state: decided ? 'now' : 'todo' },
        { title: 'It gets a seat', detail: 'When one is open', state: 'todo' },
      ];
  return [{ title: 'Sent', detail: a.sentAt ? date(a.sentAt) : undefined, state: a.sentAt ? 'done' : 'todo' }, checks, ...rest];
}

const SAID: Record<ApplicationEvent['action'], string> = {
  created: 'Started',
  sent: 'Sent',
  opened: 'Opened',
  correction: 'Asked for a correction',
  approved: 'Approved',
  declined: 'Not approved',
  withdrawn: 'Withdrawn',
};

export function History({ events }: { events: ApplicationEvent[] }) {
  return (
    <ul className="events">
      {events.map((e, i) => (
        <li key={i}>
          <b>{dateTime(e.at)}</b> <span>· {SAID[e.action]} by {e.by}</span>
          {e.note && <blockquote>{e.note}</blockquote>}
        </li>
      ))}
    </ul>
  );
}

/** An application that was sent: where it stands, and what was in it. */
function ApplicationStatus({ a }: { a: MyApplication }) {
  const [withdrawing, setWithdrawing] = useState(false);
  const what = a.kind === 'authority' ? `${authorityKindName(a.authorityKind).toLowerCase()}, ${countryName(a.country)}` : countryName(a.country);
  return (
    <>
      <Head back={['Add an organization', '/organizations/new']} title={<>{a.legalName} <Tag tone={STATUS[a.status].tone}>{STATUS[a.status].mine}</Tag></>}
        sub={`Application for ${article(a.kind)}: ${what}.${a.sentAt ? ` Sent ${date(a.sentAt)}.` : ''}`} />
      {a.status === 'sent' && <Note tone="info" title="Warrant Desk is checking it">It emails you when it decides, or if it needs a correction.</Note>}
      {a.status === 'approved' && a.orgId && (
        <Note tone="ok" title={`${a.legalName} is in your account`} action={<Btn sm kind="pri" to={`/org/${a.orgId}`}>Open it</Btn>}>
          {a.message ? `“${a.message}” ` : ''}{a.kind === 'authority' ? 'Next, create its account. Warrant Desk then proposes it to the custodians.' : 'Next, create its account and switch on its node. Warrant Desk then offers it a seat.'}
        </Note>
      )}
      {a.status === 'declined' && <Note tone="bad" title="Warrant Desk did not approve it">{a.message ? `“${a.message}” ` : ''}Its papers have been deleted. You can apply again.</Note>}
      {a.status === 'withdrawn' && <Note title="You withdrew this application">Its papers have been deleted.</Note>}
      <Track steps={steps(a)} />
      <div className="split">
        <Sec title="What you sent">
          <KV rows={[
            ['Legal name', a.legalName],
            [a.kind === 'authority' ? 'What it is' : 'Kind', a.kind === 'authority' ? authorityKindName(a.authorityKind) : 'Custodian'],
            ['Country', countryName(a.country)],
            a.registrationNumber ? ['Registration number', a.registrationNumber] : null,
            a.website ? ['Official website', a.website] : null,
            a.kind === 'custodian' ? ['Independent of Warrant Desk', a.independent ? `Yes. ${a.independenceNote ?? ''}` : 'No'] : null,
            ['You', <>{a.position}{a.workEmail && <span className="under">{a.workEmail}</span>}</>],
          ]} />
          {a.orgId && <Papers kind={a.kind} orgId={a.orgId} empty={<p className="fine">No papers.</p>} />}
        </Sec>
        <Sec title="History">
          <History events={a.events} />
        </Sec>
      </div>
      {a.status === 'sent' && <div className="acts"><Btn kind="dng" sm onClick={() => setWithdrawing(true)}>Withdraw the application</Btn></div>}
      {withdrawing && <Withdraw a={a} onClose={() => setWithdrawing(false)} />}
    </>
  );
}

export default function ApplicationPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const me = useMe().data;
  const q = useMyApplication(id);
  if (!me) return <Loading big />;
  if (!id) return <ApplicationForm me={me} initialKind={params.get('kind') === 'custodian' ? 'custodian' : 'authority'} />;
  if (q.isError) return <Failed what="This application could not be loaded" retry={() => void q.refetch()} />;
  if (!q.data) return <Loading big />;
  return EDITABLE.includes(q.data.status) ? <ApplicationForm key={q.data.id} a={q.data} me={me} initialKind={q.data.kind} /> : <ApplicationStatus a={q.data} />;
}
