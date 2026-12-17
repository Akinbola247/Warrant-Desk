/** A proposed change, shown the same way to custodians and to the operator. */
import type { ReactNode } from 'react';
import { actionParts, proposalMeaning, proposalStage, proposalTitle } from '../lib/describe';
import { date } from '../lib/format';
import { useNames } from '../lib/names';
import type { Council, Proposal } from '../lib/queries';
import { Seats, Tag } from './kit';
import { seatName } from './warrant';

export function ProposalCard({ p, council, children }: { p: Proposal; council?: Council; children?: ReactNode }) {
  const names = useNames();
  const st = proposalStage(p);
  const yes = p.votes.filter((v) => v.approve).length;
  const [tag, values] = actionParts(p.action);
  return (
    <article className="prop">
      <div className="sec-h"><div><h3>{proposalTitle(p.action, names)}</h3><p>Proposal #{p.id}, opened {date(p.createdAt)}</p></div><Tag tone={st.tone}>{st.label}</Tag></div>
      {proposalMeaning(p.action, council?.seats).map((m) => <p key={m}>{m}</p>)}
      <p className="fine"><Seats votes={p.votes} /> {yes} of 2 approvals needed.{st.when && ` ${st.when}.`}{tag === 'ReplaceCustodian' && (p.status === 'open' || p.status === 'queued') && (p.nomineeAccepted ? ' The new custodian has accepted.' : ' The new custodian has not accepted yet.')}</p>
      {p.votes.length > 0 && <ul className="dots-l">{p.votes.map((v) => <li key={v.seat}>{seatName(council, v.seat)} {v.approve ? 'approved' : 'refused'}{v.note && `: “${v.note}”`}</li>)}</ul>}
      <details><summary>Exact change on Stellar</summary><pre>{JSON.stringify({ [tag]: values }, null, 2)}</pre></details>
      {children}
    </article>
  );
}
