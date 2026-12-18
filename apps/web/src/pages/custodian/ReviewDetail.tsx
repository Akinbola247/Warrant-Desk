import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { read as readContract } from '@warrant-desk/chain';
import { chain } from '../../lib/client';
import { date, dateTime, periodOf, plural, sha256Hex, unixDate } from '../../lib/format';
import { useMe, useRequesters, useRules, useWarrants } from '../../lib/queries';
import { voteWarrant } from '../../lib/registry';
import { scopeRule } from '../../lib/scope';
import { useOrgContext } from '../../lib/useOrg';
import { canReceive, requestOrder, useDocuments, useOrderRequests } from '../../lib/documents';
import { KIND_INDEX } from '../../ui/approval';
import { FileInput, OpenedActions, ReceiveButton, useOpened } from '../../ui/documents';
import { AreaField, Btn, Check, Checks, Dialog, Empty, ErrorNote, Failed, Head, Icon, KV, Lnk, Loading, Note, Sec, WarrantTag, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { Decisions, OnRecord, WarrantPaper, seatName } from '../../ui/warrant';
import { useSeat } from './common';

/** Asks the authority to share the signed order with this custodian. It gives no access by itself. */
function AskForOrder({ warrant, authority, pending }: { warrant: number; authority: string; pending: boolean }) {
  const qc = useQueryClient();
  const requests = useOrderRequests(warrant, pending);
  const ask = useAction(async () => {
    const r = await requestOrder(warrant);
    await qc.invalidateQueries({ queryKey: ['order-requests', warrant] });
    toast(r.again ? `You already asked ${authority} today` : `${authority} was emailed`);
  });
  if (!pending) return null;
  const last = requests.data?.[0];
  const waiting = last && !last.answeredAt && Date.now() - Date.parse(last.requestedAt) < 86_400_000;
  return (
    <>
      {waiting ? (
        <p className="fine"><Icon name="check" size={15} /> {last.by ? `${last.by} asked` : 'Asked'} {authority} on {dateTime(last.requestedAt)}. You get an email when it is shared with you. You can ask again after a day.</p>
      ) : (
        <p className="fine">
          <Btn sm icon="mail" busy={ask.busy} onClick={() => { ask.setError(null); ask.run(); }}>{ask.busy ? 'Asking…' : `Ask ${authority} to share it`}</Btn>
          {' '}We email them. Only the custodians and the officer who filed can ever open the order.
        </p>
      )}
      <ErrorNote error={ask.error} />
    </>
  );
}

export default function ReviewDetail() {
  const { id } = useParams();
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const me = useMe();
  const warrants = useWarrants();
  const requesters = useRequesters();
  const rules = useRules();
  const { seat, council } = useSeat(ctx);
  const file = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const [bad, setBad] = useState('');
  const [local, setLocal] = useState<{ name: string; match: boolean } | null>(null);
  const { opened, open } = useOpened();
  const [ask, setAsk] = useState<boolean | null>(null);
  const [read, setRead] = useState(false);
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));
  const orders = useDocuments({ kind: 'order', account: w?.requester, fingerprint: w?.docHash.toLowerCase() }, Boolean(w));
  const order = orders.data?.[0];
  // The subject's verified country, if any: an unverified account may be named by any approved authority.
  const subjectAccount = w?.subject.named ?? w?.revealed ?? undefined;
  const subjectCountry = useQuery({
    queryKey: ['country-of', subjectAccount],
    queryFn: async () => (await readContract<string | null | undefined>(chain, chain.contracts.policy, 'country_of', { account: subjectAccount! })) ?? null,
    enabled: Boolean(subjectAccount),
    staleTime: 60_000,
  });
  // Opening it here proves it is the file named on Stellar: nothing else opens.
  const doc = local ?? (opened ? { name: opened.name, match: true } : null);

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
          <Sec title={canVote ? '1. Read the signed order' : 'The signed order'}>
            {local ? (
              <Note tone={local.match ? 'ok' : 'bad'} title={local.match ? 'The document matches' : 'This is not the same file'} action={<Btn sm onClick={() => setLocal(null)}>{order ? 'Use the one sent here' : 'Try another file'}</Btn>}>{local.match ? `${local.name} is identical to the one the authority used.` : `${local.name} differs from the one the authority used. Ask them for the exact file before you decide.`}</Note>
            ) : opened ? (
              <>
                <Note tone="ok" title="This is the document the warrant was filed with">{opened.name} matches the fingerprint on the public record.</Note>
                <OpenedActions o={opened} />
              </>
            ) : order?.boxes.length ? (
              <div className="pick" data-tour="doc">
                <Icon name="doc" size={22} />
                <div><b>Sent by {w.requesterName ?? 'the authority'}</b><span>Encrypted. Only the custodians and the officer who sent it can open it. Opening also checks it against the fingerprint.</span></div>
                <Btn sm kind="pri" icon="lock" busy={open.busy} onClick={() => open.run(order)}>{open.busy ? 'Opening…' : 'Open the order'}</Btn>
              </div>
            ) : !seat || ctx.org.role === 'member' ? (
              <Note title="You cannot open the order">{seat ? 'Owners, admins and officers of a custodian can.' : 'Only custodians who hold a seat can.'}</Note>
            ) : order ? (
              <>
                {canReceive(me.data) ? (
                  <Note tone="info" title="The order is on its way to you">Your passkey could receive files only after {w.requesterName ?? 'the authority'} sent it. It reaches you by itself as soon as the officer who filed, or another custodian, is signed in to Warrant Desk. This page updates when it arrives.</Note>
                ) : (
                  <Note tone="warn" title="Set up your passkey to receive the order" action={<ReceiveButton />}>It is encrypted to each custodian’s passkey, and yours cannot receive files yet. After this one step it reaches you by itself.</Note>
                )}
                <AskForOrder warrant={w.id} authority={w.requesterName ?? 'the authority'} pending={w.status === 'pending'} />
              </>
            ) : orders.isError ? (
              <Note tone="warn" title="The order could not be loaded" action={<Btn sm onClick={() => orders.refetch()}>Try again</Btn>}>You can still compare a copy the authority sends you.</Note>
            ) : (
              <div className="pick" data-tour="doc">
                <Icon name="file" size={22} />
                <div><b>The authority has not sent the order here</b><span>Ask them to add it, or choose the copy they sent you. Your copy is compared on your computer and not uploaded.</span></div>
                <Btn sm onClick={() => file.current?.click()}>Choose file</Btn>
              </div>
            )}
            {!local && !opened && !order && !orders.isError && !orders.isPending && seat && ctx.org.role !== 'member' && (
              <AskForOrder warrant={w.id} authority={w.requesterName ?? 'the authority'} pending={w.status === 'pending'} />
            )}
            <ErrorNote error={open.error} />
            {!local && order && <p className="fine"><Lnk onClick={() => file.current?.click()}>Compare a copy you already have</Lnk></p>}
            <FileInput label="Your copy of the order" inputRef={file} onFile={async (f) => setLocal({ name: f.name, match: (await sha256Hex(f.bytes)) === w.docHash.toLowerCase() })} />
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
              hidden ? ['todo', 'The account’s country', 'Hidden for now. It is checked when the records are opened'] : w.violation ? ['bad', 'The account is not in the authority’s country'] : subjectCountry.data === null ? ['ok', 'The account is not verified', 'It has no country on record, so any approved authority may ask about it'] : ['ok', 'The account is verified in the authority’s country'],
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
          {ask && !doc?.match && <><Note tone="warn" title="You haven’t opened the order here">Approve only if you have checked it another way.</Note><Check checked={read} onChange={setRead}>I have read the signed order</Check></>}
          <p className="fine">Your vote is public and cannot be changed.</p>
          <ErrorNote error={vote.error} />
        </Dialog>
      )}
    </>
  );
}
