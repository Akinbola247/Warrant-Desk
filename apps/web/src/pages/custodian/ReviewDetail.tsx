import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { date, periodOf, plural, sha256Hex, unixDate } from '../../lib/format';
import { useRequesters, useRules, useWarrants } from '../../lib/queries';
import { voteWarrant } from '../../lib/registry';
import { scopeRule } from '../../lib/scope';
import { useOrgContext } from '../../lib/useOrg';
import { KIND_INDEX } from '../../ui/approval';
import { AreaField, Btn, Check, Checks, Dialog, Empty, ErrorNote, Failed, Head, Icon, KV, Loading, Note, Sec, WarrantTag, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { Decisions, OnRecord, WarrantPaper, seatName } from '../../ui/warrant';
import { useSeat } from './common';

export default function ReviewDetail() {
  const { id } = useParams();
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const warrants = useWarrants();
  const requesters = useRequesters();
  const rules = useRules();
  const { seat, council } = useSeat(ctx);
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const [bad, setBad] = useState('');
  const [doc, setDoc] = useState<{ name: string; match: boolean } | null>(null);
  const [ask, setAsk] = useState<boolean | null>(null);
  const [read, setRead] = useState(false);
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));

  const vote = useAction(async (approve: boolean) => {
    await voteWarrant(ctx!.account!, w!.id, seat!.seat, approve, note.trim());
    await qc.invalidateQueries({ queryKey: ['warrants'] });
    setAsk(null);
    toast('Your vote is on the public record');
  });

  if (!ctx) return <NotFound />;
  const back: [string, string] = ['Reviews', `/org/${ctx.org.id}/review`];
  if (warrants.isPending || council.isPending) return <><Head title="Warrant" back={back} /><Loading lines={7} big /></>;
  if (!warrants.data || !council.data) return <><Head title="Warrant" back={back} /><Failed what="This warrant could not be loaded" retry={() => { void warrants.refetch(); void council.refetch(); }} /></>;
  if (!w) return <><Head title="Warrant" back={back} /><Empty icon="doc" title={`There is no warrant #${id}`} action={<Btn to={back[1]}>Back to reviews</Btn>}>Check the number. A warrant filed in the last minute may take a moment to appear.</Empty></>;

  const p = periodOf(w);
  const r = requesters.data?.requesters.find((x) => x.account === w.requester);
  const rule = scopeRule(rules.data, r?.country, KIND_INDEX[w.kind]);
  const mine = seat && w.votes.find((v) => v.seat === seat.seat);
  const yes = w.votes.filter((v) => v.approve);
  const no = w.votes.filter((v) => !v.approve);
  const hidden = Boolean(w.subject.sealed && !w.revealed);
  const canVote = Boolean(seat?.custodian?.accepted && ctx.canSign && !mine && w.status === 'pending');
  const others = [1, 2, 3].filter((s) => s !== seat?.seat && !w.votes.some((v) => v.seat === s)).map((s) => seatName(council.data, s));

  const refuse = () => {
    if (!note.trim()) return setBad('Write why you are refusing. The authority and the public will read it.');
    vote.setError(null);
    setAsk(false);
  };
  const approve = () => { setRead(false); vote.setError(null); setAsk(true); };

  const standing = mine
    ? <Note tone="ok" title={`You ${mine.approve ? 'approved' : 'refused'} this warrant`}>{w.status === 'pending' ? `${plural(yes.length, 'approval')} and ${plural(no.length, 'refusal')} so far. ${others.join(' or ')} decides next.` : mine.approve && w.status === 'approved' ? 'Your node answers when the officer opens the records. You don’t need to do anything else.' : 'It has been decided. You don’t need to do anything else.'}</Note>
    : w.status !== 'pending' ? <Note title="This warrant has been decided">Votes cannot be added or changed.</Note>
      : !seat?.custodian?.accepted ? <Note tone="info" title="You can read this, but not vote">{ctx.org.legal_name} does not hold an accepted seat.</Note>
        : !ctx.canSign ? <Note tone="warn" title="You can read this, but not vote" action={<Btn sm to={`/org/${ctx.org.id}?tab=signing`}>See who can sign</Btn>}>Voting needs signing access for {ctx.org.legal_name}.</Note> : null;

  return (
    <>
      <Head title={`Warrant #${w.id}`} sub={w.reference} actions={<WarrantTag status={w.status} />} back={back} />
      {w.violation && <Note tone="bad" title="The account was in another country">When the account was shown, the network found it outside the authority’s country. This is on the public record.</Note>}
      <div className="split">
        <div>
          <WarrantPaper w={w} />
          <Sec title="What each custodian decided"><Decisions w={w} council={council.data} mine={seat?.seat} /></Sec>
        </div>
        <div>
          {standing}
          <Sec title={canVote ? '1. Compare the document' : 'Compare the document'}>
            {doc ? <Note tone={doc.match ? 'ok' : 'bad'} title={doc.match ? 'The document matches' : 'This is not the same file'} action={<Btn sm onClick={() => file.current?.click()}>Try another file</Btn>}>{doc.match ? `${doc.name} is identical to the one the authority used.` : `${doc.name} differs from the one the authority used. Ask them for the exact file before you decide.`}</Note> : (
              <div className="pick" data-tour="doc">
                <Icon name="file" size={22} />
                <div><b>Your copy of the order</b><span>The authority sends it to you directly. It is compared on your computer and not uploaded.</span></div>
                <Btn sm onClick={() => file.current?.click()}>Choose file</Btn>
              </div>
            )}
            <input ref={file} type="file" hidden aria-label="Your copy of the order" onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) setDoc({ name: f.name, match: (await sha256Hex(new Uint8Array(await f.arrayBuffer()))) === w.docHash.toLowerCase() });
            }} />
          </Sec>
          <Sec title={canVote ? '2. Judge for yourself' : 'What to judge'}>
            <ul className="dots-l">
              <li>Is it signed, and by someone with the power to sign it?</li>
              <li>{hidden ? 'Does it name one account holder?' : 'Does it name this account holder?'}</li>
              <li>Does it cover these dates, and no fewer?</li>
              <li>{w.subject.sealed ? `Does it justify delaying notice to the holder until ${unixDate(w.embargoUntil)}?` : 'Is telling the holder now in line with the order?'}</li>
            </ul>
          </Sec>
          {canVote && (
            <section className="next" data-tour="decide">
              <h2>3. Your decision</h2>
              <AreaField label="Public note" max={200} value={note} onChange={(v) => { setNote(v); setBad(''); }} error={bad} help="Required to refuse, optional to approve. Everyone can read it, so leave out personal details." />
              <div className="acts"><Btn kind="pri" first="vote" disabled={doc?.match === false} onClick={approve}>Approve</Btn><Btn kind="dng" first="vote" onClick={refuse}>Refuse</Btn></div>
              <p className="fine">{doc?.match === false ? 'You cannot approve while the document does not match.' : 'Your vote is public and cannot be changed.'}</p>
            </section>
          )}
          <Sec title="Already checked by the network">
            <Checks items={[
              r ? [r.status === 'active' ? 'ok' : 'bad', r.status === 'active' ? 'The authority is approved to file' : 'The authority has since been suspended', `Approved ${date(r.accreditedAt)}`] : ['ok', 'The authority was approved when it filed'],
              rule ? [p.days <= rule.max_window_days ? 'ok' : 'warn', p.days <= rule.max_window_days ? 'The dates are within the limit' : 'The dates are longer than today’s limit', `${p.days} of ${plural(rule.max_window_days, 'day')}`] : ['ok', 'The dates were within the limit when it was filed', plural(p.days, 'day')],
              hidden ? ['todo', 'The account’s country', 'Hidden for now. It is checked when the records are opened'] : w.violation ? ['bad', 'The account is not in the authority’s country'] : ['ok', 'The account is verified in the authority’s country'],
            ]} />
          </Sec>
        </div>
      </div>
      <OnRecord w={w} council={council.data} />

      {ask !== null && (
        <Dialog
          title={ask ? `Approve warrant #${w.id}?` : `Refuse warrant #${w.id}?`} onClose={() => setAsk(null)} busy={vote.busy}
          footer={<><Btn onClick={() => setAsk(null)} disabled={vote.busy}>Go back</Btn><Btn kind={ask ? 'pri' : 'dng'} icon="finger" busy={vote.busy} disabled={ask && !doc?.match && !read} onClick={() => vote.run(ask)}>{ask ? 'Approve' : 'Refuse'}</Btn></>}
        >
          <p>{ask
            ? yes.length ? `${seatName(council.data, yes[0].seat)} has already approved. With your vote there are two, so the officer will be able to open this account’s payments for ${p.from} to ${p.to}.` : 'This is the first approval. One more custodian has to approve before anything can be opened.'
            : no.length ? `${seatName(council.data, no[0].seat)} has already refused. With your vote there are two, which ends this warrant. Nothing will be opened.` : yes.length ? `One custodian has approved. If you refuse, ${others.join(' or ')} decides.` : 'This is the first refusal. A second one ends this warrant.'}</p>
          {note.trim() && <KV rows={[['Your public note', note.trim()]]} />}
          {ask && !doc?.match && <><Note tone="warn" title="You haven’t compared the document here">Approve only if you have checked it another way.</Note><Check checked={read} onChange={setRead}>I have read the signed order</Check></>}
          <p className="fine">Your vote is public and cannot be changed.</p>
          <ErrorNote error={vote.error} />
        </Dialog>
      )}
    </>
  );
}
