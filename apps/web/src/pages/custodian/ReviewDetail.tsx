import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { voteWarrant } from '../../lib/registry';
import { scopeRule } from '../../lib/scope';
import { useRequesters, useRules, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { sha256Hex } from '../../lib/format';
import { Banner, Country, Dialog, Empty, ErrorNote, Field, Icon, Loading, Note, PageHead, Spinner, Tag, WarrantTag, useAction } from '../../ui/kit';
import { Instrument, KIND_LABEL, SeatDecisions, WarrantLifecycle, WarrantTimeline } from '../../ui/warrant';
import { useSeat } from './common';

const KIND_INDEX = { tax_authority: 0, financial_regulator: 1, court: 2, law_enforcement: 3 } as const;

export default function ReviewDetail() {
  const { id } = useParams();
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const warrants = useWarrants();
  const requesters = useRequesters();
  const rules = useRules();
  const { seat, council } = useSeat(ctx);
  const [note, setNote] = useState('');
  const [check, setCheck] = useState<{ name: string; match: boolean } | null>(null);
  const [confirm, setConfirm] = useState<boolean | null>(null);
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));

  const vote = useAction(async (approve: boolean) => {
    await voteWarrant(ctx!.account!, w!.id, seat!.seat, approve, note.trim());
    await qc.invalidateQueries({ queryKey: ['warrants'] });
    setNote('');
    setConfirm(null);
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (warrants.isLoading) return <Loading />;
  if (!w) return <Empty icon="doc" title={`Warrant #${id} is not on the log`} />;
  const r = requesters.data?.requesters.find((x) => x.account === w.requester);
  const rule = scopeRule(rules.data, r?.country, KIND_INDEX[w.kind]);
  const days = Math.round((w.to - w.from) / 86400);
  const myVote = seat && w.votes.find((v) => v.seat === seat.seat);
  const canVote = Boolean(seat && seat.custodian?.accepted && !myVote && w.status === 'pending' && ctx.canSign);

  return (
    <div className="stack-l">
      <PageHead
        crumb={<Link className="crumb" to={`/org/${ctx.org.id}/review`}><Icon name="back" size={14} />Review queue</Link>}
        title={`Warrant #${w.id}`}
        meta={<WarrantTag status={w.status} />}
        sub={<>{w.requesterName ?? 'Authority'} · {KIND_LABEL[w.kind]} · {w.reference}</>}
      />
      <section className="card card-p"><WarrantLifecycle w={w} /></section>
      {w.violation && <Banner tone="bad" icon="alert" title="Jurisdiction flag">The account turned out to be outside the authority’s jurisdiction when it was unsealed.</Banner>}

      <div className="split">
        <Instrument w={w} />

        <aside className="stack sticky">
          <section className="card">
            <div className="card-h">
              <div className="grow"><h3>Your decision</h3><p>{seat ? <>Voting as seat {seat.seat}, {seat.custodian?.name}</> : 'Your organization does not hold a seat'}</p></div>
            </div>
            <div className="card-b stack">
              <ul className="checklist">
                <li className={r?.status === 'active' ? 'pass' : 'fail'}>
                  <Icon name={r?.status === 'active' ? 'checkCircle' : 'xCircle'} size={16} />
                  <span className="grow">{r ? 'Accredited authority' : 'Not an accredited authority'}<span>{r ? <>{KIND_LABEL[r.kind]} in <Country code={r.country} />{r.status !== 'active' && ' · suspended'}</> : 'The registry would have refused this filing'}</span></span>
                </li>
                <li className={rule && days <= rule.max_window_days ? 'pass' : 'warn'}>
                  <Icon name={rule && days <= rule.max_window_days ? 'checkCircle' : 'alert'} size={16} />
                  <span className="grow">Period of {days} days<span>{rule ? `The rules allow up to ${rule.max_window_days}` : 'No rule found for this authority'}</span></span>
                </li>
                <li className="pass">
                  <Icon name="checkCircle" size={16} />
                  <span className="grow">Account verified and in jurisdiction<span>Checked by the registry at filing{w.subject.sealed ? ', and again when unsealed' : ''}</span></span>
                </li>
                <li className={check ? (check.match ? 'pass' : 'fail') : 'wait'}>
                  <Icon name={check ? (check.match ? 'checkCircle' : 'xCircle') : 'clock'} size={16} />
                  <span className="grow">
                    Legal instrument matches
                    <span>{check ? (check.match ? `${check.name} is the instrument filed on-chain` : `${check.name} is not the instrument filed`) : 'Get it from the authority through your secure channel, then check it below'}</span>
                  </span>
                </li>
              </ul>
              <Field
                label="Check the instrument against the on-chain hash"
                help="Ask the authority for the same file they hashed at filing. Drop it here — it is hashed in this browser only and never uploaded. A match proves it is the instrument committed on Stellar."
              >
                <input
                  type="file"
                  className="in"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return setCheck(null);
                    const h = await sha256Hex(new Uint8Array(await f.arrayBuffer()));
                    setCheck({ name: f.name, match: h === w.docHash.toLowerCase() });
                  }}
                />
              </Field>
              {check && (
                <Note tone={check.match ? 'ok' : 'bad'} title={check.match ? 'Instrument matches' : 'Instrument does not match'}>
                  {check.match
                    ? `${check.name} has the same SHA-256 as the filing.`
                    : `${check.name} does not match sha256:${w.docHash.slice(0, 16)}… — ask the authority for the exact file they attached.`}
                </Note>
              )}

              {!seat ? null : myVote ? (
                <Note tone={myVote.approve ? 'ok' : 'bad'} title={`You ${myVote.approve ? 'approved' : 'rejected'} this warrant`}>{myVote.note ? `“${myVote.note}”` : 'No note.'}</Note>
              ) : w.status !== 'pending' ? (
                <Note tone="mut">Decided without your vote.</Note>
              ) : !seat.custodian?.accepted ? (
                <Note tone="warn">Accept your seat before voting.</Note>
              ) : !ctx.canSign ? (
                <Note tone="warn">You can’t sign for your organization’s account yet. The officer who created it can give you access on the organization page.</Note>
              ) : (
                <>
                  <Field label="Public note" htmlFor="note" help="Published with your vote. Required to reject. Never include personal data.">
                    <textarea id="note" className="in" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. Instrument checked against court record 2026/CR/1182" />
                  </Field>
                  {!check?.match && <Note tone="warn">You have not checked the instrument on this device. Approve only if you have checked it another way.</Note>}
                  <div className="grid2" style={{ gap: 8 }}>
                    <button type="button" className="btn dng" onClick={() => setConfirm(false)} disabled={vote.busy || !note.trim()} title={note.trim() ? '' : 'Explain a rejection in the note'}><Icon name="x" size={15} />Reject</button>
                    <button type="button" className="btn ok-solid" onClick={() => setConfirm(true)} disabled={vote.busy}><Icon name="check" size={15} />Approve</button>
                  </div>
                </>
              )}
              <ErrorNote error={confirm === null ? vote.error : null} />
            </div>
          </section>
          <SeatDecisions w={w} council={council.data} mySeat={seat?.seat} />
          <WarrantTimeline w={w} council={council.data} />
        </aside>
      </div>

      {confirm !== null && canVote && (
        <Dialog
          title={confirm ? `Approve warrant #${w.id}?` : `Reject warrant #${w.id}?`}
          sub={confirm ? 'With a second approval the authority can collect the disclosure of this account for this period.' : 'With a second rejection nothing can be disclosed under this warrant.'}
          icon={confirm ? 'check' : 'x'}
          tone={confirm ? 'ok' : 'bad'}
          onClose={() => setConfirm(null)}
          footer={<><button className="btn sec" onClick={() => setConfirm(null)}>Cancel</button><button className={`btn ${confirm ? 'ok-solid' : 'dng-solid'}`} onClick={() => vote.run(confirm)} disabled={vote.busy}>{vote.busy && <Spinner />}{vote.busy ? 'Signing…' : confirm ? 'Approve and sign' : 'Reject and sign'}</button></>}
        >
          <div className="hash" style={{ fontFamily: 'var(--sans)', fontSize: 13 }}>
            <div className="row-s"><Tag tone="mut">Seat {seat!.seat}</Tag><b>{confirm ? 'Approve' : 'Reject'}</b></div>
            <div style={{ marginTop: 6 }}>{note.trim() ? `“${note.trim()}”` : <span className="muted">No note</span>}</div>
          </div>
          <span className="small muted">Your vote and note are published on the transparency log and cannot be changed. You confirm with your passkey.</span>
          <ErrorNote error={vote.error} />
        </Dialog>
      )}
    </div>
  );
}
