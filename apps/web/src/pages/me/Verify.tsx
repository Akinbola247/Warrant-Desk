import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import { useTiers } from '../../lib/limits';
import { useMe } from '../../lib/queries';
import { Btn, CountryField, ErrorNote, Head, KV, Note, TxLink, onSubmit, useAction } from '../../ui/kit';
import { LegalNameDialog, useSelfReturn, useSelfStart } from '../../ui/verify';

const Facts = () => (
  <div className="two">
    <div><h3>What gets checked</h3><ul className="dots-l"><li>You are 18 or over</li><li>You are not on a sanctions list</li><li>The country that issued your document</li></ul></div>
    <div><h3>What we never receive</h3><ul className="dots-l"><li>Your name from the document</li><li>Your document number</li><li>Your date of birth or photo</li></ul></div>
  </div>
);

/** On a server without Self, a person at the compliance desk checks people instead. */
const DeskFacts = () => (
  <div className="two">
    <div><h3>What gets checked</h3><ul className="dots-l"><li>That you are the person you say you are</li><li>The country that issued your passport or ID card</li></ul></div>
    <div><h3>What goes on Stellar</h3><ul className="dots-l"><li>Only that country, against your account</li><li>Never your name, email or document</li></ul></div>
  </div>
);

export default function Verify() {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const result = params.get('result');
  const v = me.verification;
  const checking = useSelfReturn(result, v);
  const start = useSelfStart();
  const tiers = useTiers();
  const [renaming, setRenaming] = useState(false);
  const verified = v.status === 'approved';
  const fresh = !checking && (v.status === 'not_started' || v.status === 'retry');
  const desk = v.method === 'desk';
  const [country, setCountry] = useState(v.country ?? '');
  const ask = useAction(async () => {
    await api('/kyc/desk', { country });
    await qc.invalidateQueries({ queryKey: ['me'] });
  });
  const limit = tiers.verified ? `You can move up to ${tiers.verified} USDC in and out each month${tiers.open ? `, instead of ${tiers.open}` : ''}.` : `There is no monthly limit on moving money in or out${tiers.open ? `, instead of ${tiers.open} USDC each way` : ''}.`;
  const cancelled = result === 'failed' && fresh && !v.reason;

  return (
    <>
      <Head title="Identity" sub={verified ? undefined : 'Optional for personal accounts. Required before your business can be verified.'} />
      {v.status === 'pending' && (desk || v.by === 'desk') ? <Note tone="info" title="Waiting for Warrant Desk">A person at Warrant Desk will contact you to confirm who you are. You can leave this page. We will email you with the result.</Note>
        : checking || v.status === 'pending' ? <Note tone="info" title="We’re checking your proof">Usually under a minute. You can leave this page. We will email you.</Note>
        : verified ? <Note tone="ok" title="You’re verified">{tiers.verified ? `You can move up to ${tiers.verified} USDC in and out each month.` : 'There is no monthly limit on moving money in or out of your account.'}</Note>
          : v.status === 'on_hold' ? <Note tone="warn" title="A person needs to look at this">{v.reason ? `${v.reason} ` : ''}You do not need to do anything. We will email you with the result.</Note>
            : v.status === 'rejected' ? <Note tone="bad" title="This document cannot be used">{v.reason ? `${v.reason} ` : ''}You can keep using this account{tiers.open ? ` with the ${tiers.open} USDC monthly limit` : ''}. If you think this is wrong, reply to the email we sent you.</Note>
              : v.status === 'retry' && v.reason ? <Note tone="warn" title="That didn’t work. You can try again">{v.reason}</Note>
                : cancelled && <Note tone="warn" title="The check was not finished">Nothing was recorded. You can start again whenever you are ready.</Note>}
      {fresh && <Note tone="info" title="What changes when you verify">{limit} Only approved authorities in the country of your document can then file warrants about your account. While it is not verified, it has no country on record, so any approved authority can. Either way, two custodians must approve before anything is shown.</Note>}
      <KV rows={[
        ['Legal name', <>{me.user.name} {verified ? <span className="fine-i">Locked now that you are verified</span> : <Btn sm icon="edit" onClick={() => setRenaming(true)}>Correct it</Btn>}</>],
        verified && v.country ? ['Country of your document', countryName(v.country)] : null,
        v.onchain_tx ? ['Recorded on Stellar', <>{v.onchain_at && `${date(v.onchain_at)}. `}<TxLink tx={v.onchain_tx} /></>] : verified ? ['Recorded on Stellar', 'In progress. The new limit applies once this is done'] : null,
      ]} />
      {fresh && <p className="fine">Fix any mistake in your name now. It cannot be changed after you verify.</p>}
      {desk ? <DeskFacts /> : <Facts />}
      {fresh && desk && (
        <form className="narrow" onSubmit={onSubmit(() => country && ask.run())}>
          <CountryField label="Country that issued your passport or ID card" value={country} onChange={setCountry} />
          <ErrorNote error={ask.error} />
          <div className="acts"><Btn kind="pri" icon="id" submit busy={ask.busy} disabled={!country}>{v.status === 'retry' ? 'Ask again' : 'Ask Warrant Desk to verify me'}</Btn></div>
          <p className="fine">This server checks people by hand instead of with the Self app. A person at Warrant Desk contacts you to see your document.</p>
        </form>
      )}
      {fresh && !desk && (
        <>
          <ErrorNote error={start.error} />
          <div className="acts"><Btn kind="pri" icon="id" busy={start.busy} onClick={() => start.run()}>{start.busy ? 'Opening…' : v.status === 'retry' ? 'Try again' : 'Start the check'}</Btn></div>
          <p className="fine">You need the Self app on your phone, and a passport or ID card with a chip. It takes about 2 minutes. One document can verify one account.</p>
        </>
      )}
      {renaming && (
        <LegalNameDialog
          value={me.user.name} label="Full legal name" help="As on your passport or ID card. It cannot be changed after you verify." onClose={() => setRenaming(false)}
          onSave={async (name) => {
            await api('/me/name', { name }, 'PUT');
            await qc.invalidateQueries({ queryKey: ['me'] });
          }}
        />
      )}
    </>
  );
}
