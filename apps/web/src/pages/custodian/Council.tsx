import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { acceptNomination, acceptSeat, voteProposal } from '../../lib/registry';
import { type Proposal, type Seat, useProposals, useRequesters } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { actionParts, proposalTitle } from '../../lib/describe';
import { ago, dateTime, unixDateTime } from '../../lib/format';
import { Banner, Empty, ErrorNote, Icon, Loading, Note, PageHead, ProposalTag, Quorum, Spinner, Tabs, Tag, useAction } from '../../ui/kit';
import { useSeat } from './common';

function ActionDetail({ action }: { action: unknown }) {
  const [tag, v] = actionParts(action);
  return <pre className="json">{JSON.stringify({ [tag]: v }, null, 2)}</pre>;
}

function SeatCard({ s, mine }: { s: Seat; mine: boolean }) {
  return (
    <div className={`seat-card${mine ? ' mine' : ''}`}>
      <div className="between">
        <span className="lbl">Seat {s.seat}</span>
        {!s.custodian ? <Tag tone="mut">Vacant</Tag> : s.custodian.accepted ? <Tag tone="ok" icon="check">Accepted</Tag> : <Tag tone="warn" icon="clock">Not accepted</Tag>}
      </div>
      <b>{s.custodian?.name ?? 'No custodian'}</b>
      <span className="xs muted">{s.custodian ? (s.custodian.key_share ? 'Holds a key share' : 'No key share yet') : 'Seated by the operator while forming, then by proposal'}{mine && ' · your organization'}</span>
    </div>
  );
}

export default function Council() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const proposals = useProposals();
  const requesters = useRequesters();
  const { seat, council } = useSeat(ctx);
  const [tab, setTab] = useTab(['open', 'history'] as const, 'open');
  const [notes, setNotes] = useState<Record<number, string>>({});
  const names = useMemo(() => new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r.name])), [requesters.data]);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['council'] }), qc.invalidateQueries({ queryKey: ['proposals'] })]);

  const accept = useAction(async () => {
    await acceptSeat(ctx!.account!, seat!.seat);
    await refresh();
  });
  const vote = useAction(async (p: Proposal, approve: boolean) => {
    await voteProposal(ctx!.account!, p.id, seat!.seat, approve, (notes[p.id] ?? '').trim());
    await refresh();
  });
  const nominate = useAction(async (p: Proposal) => {
    await acceptNomination(ctx!.account!, p.id);
    await refresh();
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (council.isLoading || proposals.isLoading) return <Loading />;
  const all = proposals.data?.proposals ?? [];
  const nominations = all.filter((p) => {
    const [tag, v] = actionParts(p.action);
    return tag === 'ReplaceCustodian' && (v[0] as { account?: string })?.account === ctx.account?.address && !p.nomineeAccepted && (p.status === 'open' || p.status === 'queued');
  });
  const open = all.filter((p) => p.status === 'open' || p.status === 'queued');
  const closed = all.filter((p) => p.status !== 'open' && p.status !== 'queued');
  const c = council.data;
  const canVote = Boolean(seat?.custodian?.accepted && ctx.canSign);

  return (
    <div className="stack-l">
      <PageHead
        title="Council"
        sub="Governance of the network: who is accredited, which rules apply, who holds the key shares. Every proposal needs two of three custodians and then waits out a timelock."
        meta={c && <Tag tone={c.phase === 'active' ? 'ok' : 'warn'}>{c.phase === 'active' ? `Active · epoch ${c.epoch}` : c.phase === 'forming' ? 'Forming' : 'Resharing'}</Tag>}
      />
      {!ctx.account && <Banner tone="warn" icon="wallet" title="Your organization has no account yet" action={<Link className="btn sm pri" to={`/org/${ctx.org.id}`}>Set it up</Link>}>The operator seats that account.</Banner>}

      {seat && !seat.custodian?.accepted && (
        <Banner
          tone="brand"
          icon="key"
          title={`The operator seated your organization in seat ${seat.seat}`}
          action={<button className="btn pri" onClick={() => accept.run()} disabled={accept.busy || !ctx.canSign} title={ctx.canSign ? '' : 'You need signing access to the organization’s account to accept'}>{accept.busy && <Spinner />}{accept.busy ? 'Accepting…' : 'Accept the seat'}</button>}
        >
          Accept with your organization’s account to confirm you hold it; your node then joins the key generation.
          <ErrorNote error={accept.error} />
        </Banner>
      )}
      {nominations.map((p) => (
        <Banner key={p.id} tone="info" icon="userPlus" title={`You are nominated in proposal #${p.id}`} action={<button className="btn sm pri" onClick={() => nominate.run(p)} disabled={nominate.busy || !ctx.canSign}>{nominate.busy && <Spinner />}Accept nomination</button>}>
          {proposalTitle(p.action, names)}. Accept so the proposal can take effect.
        </Banner>
      ))}
      <ErrorNote error={nominate.error} />

      {c && (
        <section className="card">
          <div className="card-h"><div className="grow"><h3>Seats</h3><p>Any two accepted custodians can approve a warrant or a proposal.</p></div><Link className="btn sm ghost" to="/public/council">Public view <Icon name="arrow" size={13} /></Link></div>
          <div className="card-b seat-grid">{c.seats.map((s) => <SeatCard key={s.seat} s={s} mine={s.seat === seat?.seat} />)}</div>
          {!seat && <div className="card-f small muted">Your organization does not hold a seat. The operator seats custodians while the council forms; afterwards it takes a proposal.</div>}
        </section>
      )}

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['open', 'In progress', open.length], ['history', 'History', closed.length]]} value={tab} onChange={setTab} />
        </div>
        {tab === 'open' ? (
          !open.length ? <Empty icon="checkCircle" title="No proposals in progress">The operator opens proposals to accredit authorities, change rules or replace custodians.</Empty> : (
            <div className="rows">
              {open.map((p) => {
                const yes = p.votes.filter((v) => v.approve).length;
                const mine = seat && p.votes.find((v) => v.seat === seat.seat);
                return (
                  <div key={p.id} className="proposal">
                    <div className="between" style={{ alignItems: 'flex-start' }}>
                      <div className="stack-s" style={{ gap: 2 }}>
                        <span className="xs muted">Proposal #{p.id} · opened {ago(p.createdAt)}</span>
                        <b style={{ fontSize: 15 }}>{proposalTitle(p.action, names)}</b>
                      </div>
                      <div className="row-s"><Quorum yes={yes} no={p.votes.length - yes} /><ProposalTag status={p.status} /></div>
                    </div>
                    {p.status === 'queued' && p.executableAt && <Note tone="info" icon="hourglass">Approved. The operator can execute it from {unixDateTime(p.executableAt)}.</Note>}
                    {p.votes.length > 0 && (
                      <ul className="vote-list">
                        {p.votes.map((v) => (
                          <li key={v.seat}><Tag tone={v.approve ? 'ok' : 'bad'} icon={v.approve ? 'check' : 'x'}>Seat {v.seat}</Tag><span className="small">{v.note ? `“${v.note}”` : <span className="muted">No note</span>}</span><span className="xs muted" title={dateTime(v.at)}>{ago(v.at)}</span></li>
                        ))}
                      </ul>
                    )}
                    <details><summary className="small">Exact on-chain action</summary><ActionDetail action={p.action} /></details>
                    {p.status === 'open' && seat && !mine && (
                      canVote ? (
                        <div className="row">
                          <input className="in grow" placeholder="Public note (optional)" value={notes[p.id] ?? ''} onChange={(e) => setNotes({ ...notes, [p.id]: e.target.value })} maxLength={200} />
                          <button className="btn dng" onClick={() => vote.run(p, false)} disabled={vote.busy}><Icon name="x" size={15} />Reject</button>
                          <button className="btn ok-solid" onClick={() => vote.run(p, true)} disabled={vote.busy}>{vote.busy ? <Spinner /> : <Icon name="check" size={15} />}Approve</button>
                        </div>
                      ) : <span className="small muted">{seat.custodian?.accepted ? 'You need signing access to your organization’s account to vote.' : 'Accept your seat to vote.'}</span>
                    )}
                    {mine && <span className="small muted">You voted to {mine.approve ? 'approve' : 'reject'}.</span>}
                  </div>
                );
              })}
              <div style={{ padding: '0 20px' }}><ErrorNote error={vote.error} /></div>
            </div>
          )
        ) : !closed.length ? <Empty icon="inbox" title="No decided proposals yet" /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Proposal</th><th>Action</th><th>Custodians</th><th>Outcome</th><th className="right">Opened</th></tr></thead>
              <tbody>
                {closed.map((p) => {
                  const yes = p.votes.filter((v) => v.approve).length;
                  return (
                    <tr key={p.id}>
                      <th>#{p.id}</th>
                      <td>{proposalTitle(p.action, names)}</td>
                      <td><Quorum yes={yes} no={p.votes.length - yes} /></td>
                      <td><ProposalTag status={p.status} /></td>
                      <td className="right small muted nowrap" title={dateTime(p.createdAt)}>{ago(p.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
