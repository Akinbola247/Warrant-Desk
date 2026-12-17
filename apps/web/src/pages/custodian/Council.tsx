import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { actionParts, proposalMeaning, proposalStage, proposalTitle } from '../../lib/describe';
import { date, plural } from '../../lib/format';
import { useNames } from '../../lib/names';
import { type Proposal, useProposals } from '../../lib/queries';
import { acceptNomination, acceptSeat, voteProposal } from '../../lib/registry';
import { useOrgContext } from '../../lib/useOrg';
import { AreaField, Btn, Checks, Dialog, Empty, ErrorNote, Failed, Head, Loading, Note, Row, Rows, Sec, Table, Tag, Term, toast, useAction } from '../../ui/kit';
import { ProposalCard } from '../../ui/proposal';
import { NotFound } from '../../ui/shell';
import { useSeat } from './common';

export default function Council() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const proposals = useProposals();
  const names = useNames();
  const { seat, council } = useSeat(ctx);
  const [ask, setAsk] = useState<{ p: Proposal; approve: boolean } | null>(null);
  const [offer, setOffer] = useState<{ p?: Proposal; seat: number } | null>(null);
  const [note, setNote] = useState('');
  const refresh = () => Promise.all(['council', 'proposals'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const vote = useAction(async () => {
    await voteProposal(ctx!.account!, ask!.p.id, seat!.seat, ask!.approve, note.trim());
    await refresh();
    setAsk(null);
    toast('Your vote is on the public record');
  });
  const accept = useAction(async () => {
    if (offer!.p) await acceptNomination(ctx!.account!, offer!.p.id);
    else await acceptSeat(ctx!.account!, offer!.seat);
    await refresh();
    setOffer(null);
    toast('Accepted');
  });

  if (!ctx) return <NotFound />;
  const head = <Head title="Council" sub="The three custodians, and the changes they vote on." />;
  if (council.isPending || proposals.isPending) return <>{head}<Loading lines={6} /></>;
  if (!council.data || !proposals.data) return <>{head}<Failed what="The council could not be loaded" retry={() => { void council.refetch(); void proposals.refetch(); }} /></>;
  const c = council.data;
  const all = proposals.data.proposals;
  const nominee = (p: Proposal) => {
    const [tag, v] = actionParts(p.action);
    return tag === 'ReplaceCustodian' ? (v[0] as { account?: string; seat?: number }) : undefined;
  };
  const offers = all.filter((p) => nominee(p)?.account === ctx.account?.address && !p.nomineeAccepted && (p.status === 'open' || p.status === 'queued'));
  const voting = all.filter((p) => p.status === 'open');
  const passed = all.filter((p) => p.status === 'queued');
  const past = all.filter((p) => p.status !== 'open' && p.status !== 'queued');
  const accepted = Boolean(seat?.custodian?.accepted);
  const { delays } = c;
  const wait = delays.scopeChange ? `Rule and seat changes have a public waiting period of ${plural(Math.round(delays.scopeChange / 86_400), 'day')}.` : undefined;
  const signing = <Btn sm to={`/org/${ctx.org.id}?tab=signing`}>See who can sign</Btn>;

  return (
    <>
      {head}
      {!ctx.account && <Note tone="warn" title="Your organization has no account yet" action={ctx.isAdmin && <Btn sm kind="pri" to={`/org/${ctx.org.id}`}>Create it</Btn>}>A seat is given to that account.</Note>}
      {offers.map((p) => (
        <Note key={p.id} tone="info" title={`${ctx.org.legal_name} has been offered seat ${nominee(p)?.seat}`} action={ctx.canSign ? <Btn sm kind="pri" onClick={() => { accept.setError(null); setOffer({ p, seat: Number(nominee(p)?.seat) }); }}>Accept the seat</Btn> : signing}>
          Accepting means your node will hold one part of the key and you will decide warrants. {p.status === 'open' ? 'The custodians are still voting on it.' : 'The custodians have approved it.'}
        </Note>
      ))}
      {seat && !accepted && <Note tone="warn" title={`Seat ${seat.seat} is waiting for you to accept it`} action={ctx.canSign ? <Btn sm kind="pri" onClick={() => { accept.setError(null); setOffer({ seat: seat.seat }); }}>Accept the seat</Btn> : signing}>You can vote once you have.</Note>}
      <Sec title={seat ? 'Needs your vote' : 'Being voted on'}>
        {voting.length ? voting.map((p) => {
          const mine = seat && p.votes.find((v) => v.seat === seat.seat);
          return (
            <ProposalCard key={p.id} p={p} council={c}>
              {mine ? <Note tone="ok" title={`You ${mine.approve ? 'approved' : 'rejected'} this`}>It is waiting for the other custodians.</Note>
                : accepted && (ctx.canSign
                  ? <div className="acts" data-tour="pvote"><Btn kind="pri" first="vote" onClick={() => { setNote(''); vote.setError(null); setAsk({ p, approve: true }); }}>Approve</Btn><Btn kind="dng" first="vote" onClick={() => { setNote(''); vote.setError(null); setAsk({ p, approve: false }); }}>Reject</Btn></div>
                  : <Note tone="warn" title="Voting needs signing access" action={signing} />)}
            </ProposalCard>
          );
        }) : <Empty icon="checkc" title="No proposals to vote on">Warrant Desk proposes changes to rules, seats and approved authorities. We email you when one opens.</Empty>}
      </Sec>
      {passed.length > 0 && <Sec title="Decided, not yet in effect" sub={wait}>{passed.map((p) => <ProposalCard key={p.id} p={p} council={c} />)}</Sec>}
      <Sec title="Seats" sub={<>{c.phase === 'forming' ? 'The council is still being formed.' : c.phase === 'resharing' ? 'The key is being split again between the custodians.' : 'Any two can approve a warrant or a change.'} <Term k="council">What is the council?</Term></>}>
        <Table cols={['Seat', 'Custodian', 'Independence', 'Status']} rows={c.seats.map((s) => ({ key: s.seat, cells: s.custodian ? [s.seat, <><b>{s.custodian.name}</b>{s.seat === seat?.seat && ' (you)'}</>, s.custodian.independent ? 'Independent' : 'Run by the operator', !s.custodian.accepted ? <Tag tone="warn">Has not accepted yet</Tag> : s.custodian.key_share ? <Tag tone="ok">Holds a key share</Tag> : <Tag tone="info">Waiting for its key share</Tag>] : [s.seat, 'Empty', '', ''] }))} />
      </Sec>
      {past.length > 0 && <Sec title="History"><Rows>{past.map((p) => { const st = proposalStage(p); return <Row key={p.id} icon="checkc" title={proposalTitle(p.action, names)} right={<Tag tone={st.tone}>{st.label}</Tag>}>Proposal #{p.id}, opened {date(p.createdAt)}. {p.votes.map((v) => `Custodian ${v.seat} ${v.approve ? 'approved' : 'rejected'}${v.note ? `: “${v.note}”` : ''}`).join('. ')}</Row>; })}</Rows></Sec>}

      {ask && (
        <Dialog title={ask.approve ? 'Approve this change?' : 'Reject this change?'} onClose={() => setAsk(null)} busy={vote.busy} footer={<><Btn onClick={() => setAsk(null)} disabled={vote.busy}>Go back</Btn><Btn kind={ask.approve ? 'pri' : 'dng'} icon="finger" busy={vote.busy} onClick={() => vote.run()}>{ask.approve ? 'Approve' : 'Reject'}</Btn></>}>
          <p><b>{proposalTitle(ask.p.action, names)}</b></p>
          {proposalMeaning(ask.p.action, c.seats).map((m) => <p key={m}>{m}</p>)}
          <AreaField label="Public note" optional max={200} value={note} onChange={setNote} />
          <p className="fine">Your vote is public and cannot be changed.</p>
          <ErrorNote error={vote.error} />
        </Dialog>
      )}
      {offer && (
        <Dialog title={`Accept seat ${offer.seat}?`} onClose={() => setOffer(null)} busy={accept.busy} footer={<><Btn onClick={() => setOffer(null)} disabled={accept.busy}>Not now</Btn><Btn kind="pri" icon="finger" busy={accept.busy} onClick={() => accept.run()}>Accept</Btn></>}>
          <Checks items={[
            ['ok', 'Your node will hold one key share', 'It must stay online to answer approved warrants.'],
            ['ok', 'You will vote on warrants and rule changes', 'Every vote is public under your organization’s name.'],
            ['warn', 'Leaving later takes a vote', `A seat change needs two of three custodians${delays.custodianChange ? ` and a ${plural(Math.round(delays.custodianChange / 86_400), 'day')} wait` : ''}.`],
          ]} />
          <ErrorNote error={accept.error} />
        </Dialog>
      )}
    </>
  );
}
