import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { STATUS, authorityKindName, createBusiness, kindName, useMyApplications } from '../../lib/applications';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { Btn, Checks, CountryField, Dialog, ErrorNote, Head, Loading, Note, Sec, Table, Tag, TextField, onSubmit, toast, useAction } from '../../ui/kit';

/** Setting up a business: it exists the moment it is created, with this person as its owner. */
function BusinessSetup({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  const create = useAction(async () => {
    const { id } = await createBusiness(name.trim(), country);
    await qc.invalidateQueries({ queryKey: ['me'] });
    toast(`${name.trim()} is set up`);
    navigate(`/org/${id}/wallet`);
  });
  const ok = name.trim().length > 1 && Boolean(country);
  return (
    <Dialog side title="Set up a business" sub="You become its owner. It works straight away." onClose={onClose} busy={create.busy}
      footer={<><Btn onClick={onClose} disabled={create.busy}>Cancel</Btn><Btn kind="pri" submit="business" busy={create.busy} disabled={!ok}>Create the business</Btn></>}>
      <form id="business" onSubmit={onSubmit(() => ok && create.run())}>
        <TextField label="Legal name" help="As it appears on the company register." value={name} max={120} onChange={setName} autoComplete="organization" />
        <CountryField label="Country where it is registered" value={country} onChange={setCountry} />
        <h3>What happens next</h3>
        <Checks items={[
          ['ok', 'The business is created, with you as owner', 'It opens on its Money page.'],
          ['todo', 'Create its account and turn on private payments', 'Your passkey signs. You can pay and be paid from then on, up to the monthly limit for businesses that are not verified.'],
          ['todo', 'Send the business details when you are ready', 'Registration number, register and address. Once Warrant Desk checks them, payroll opens and the limit goes.'],
          ['todo', 'Invite your officers', 'They sign with their own accounts. You can require two people for each payment.'],
        ]} />
        <Note tone="info" title="Only someone who can act for this business should set it up">Warrant Desk checks this when the business details arrive, and may close a business that is not genuine.</Note>
        <ErrorNote error={create.error} />
      </form>
    </Dialog>
  );
}

export default function AddOrganization() {
  const me = useMe().data;
  const apps = useMyApplications();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const setting = params.get('business') === '1';
  const setSetting = (on: boolean) => {
    const p = new URLSearchParams(params);
    if (on) p.set('business', '1');
    else p.delete('business');
    setParams(p, { replace: true });
  };
  if (!me) return <Loading big />;
  const verified = me.verification.status === 'approved';
  const list = apps.data ?? [];

  return (
    <>
      <Head back={['Home', '/home']} title="Add an organization" sub="Set up a business now, or apply for Warrant Desk to add an authority or a custodian. You become its owner either way." />
      <div className="choose">
        <section className="choice pick">
          <Tag tone="ok">Ready in a minute</Tag>
          <h2>A business</h2>
          <p>Pay staff and suppliers privately. It is created straight away, and you become its owner.</p>
          <p className="fine">Business details are checked later, before payroll or larger amounts.</p>
          <Btn kind="pri" onClick={() => setSetting(true)}>Set up a business</Btn>
        </section>
        <section className="choice">
          <Tag tone="warn">Warrant Desk checks first</Tag>
          <h2>An authority</h2>
          <p>A tax office, regulator, court or police body that may ask to open an account's records under a warrant.</p>
          <p className="fine">Warrant Desk checks your papers, then the custodians vote on accrediting you.</p>
          <Btn onClick={() => navigate('/applications/new?kind=authority')}>Apply as an authority</Btn>
        </section>
        <section className="choice">
          <Tag tone="warn">Warrant Desk checks first</Tag>
          <h2>A custodian</h2>
          <p>Hold one of the three key shares, review every warrant and run a node that answers approved ones.</p>
          <p className="fine">Warrant Desk checks your papers, then offers you a seat when one is open.</p>
          <Btn onClick={() => navigate('/applications/new?kind=custodian')}>Apply as a custodian</Btn>
        </section>
      </div>
      {verified
        ? <Note tone="ok" title="Your identity is verified">You can apply for an authority or a custodian.</Note>
        : <Note tone="info" title="Applying for an authority or a custodian needs your identity verified" action={<Btn sm kind="pri" to="/verify">Verify</Btn>}>A business does not: you can set one up now.</Note>}

      {list.length > 0 && (
        <Sec title="Your applications" sub="Warrant Desk emails you whenever one changes.">
          <Table
            cols={['Organization', 'Kind', 'Last change', 'Where it stands', '']}
            rows={list.map((a) => ({
              key: a.id,
              cells: [
                <b>{a.legalName}</b>,
                <>{kindName(a.kind)}<span className="under">{a.kind === 'authority' ? `${authorityKindName(a.authorityKind)}, ` : ''}{countryName(a.country)}</span></>,
                date(a.updatedAt),
                <Tag tone={STATUS[a.status].tone}>{STATUS[a.status].mine}</Tag>,
                <Btn sm to={`/applications/${a.id}`}>{a.status === 'draft' || a.status === 'correction' ? 'Continue' : 'Open'}</Btn>,
              ],
            }))}
          />
        </Sec>
      )}
      <p className="fine">Invited by Warrant Desk? Open the link in your email instead: the organization is already waiting for you.</p>
      {setting && <BusinessSetup onClose={() => setSetting(false)} />}
    </>
  );
}
