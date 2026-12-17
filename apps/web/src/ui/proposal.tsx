/** A proposed change, shown the same way to custodians and to the operator. */
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { actionParts, proposalMeaning, proposalStage, proposalTitle } from '../lib/describe';
import { dossierOf, useDocuments } from '../lib/documents';
import { date } from '../lib/format';
import { useNames } from '../lib/names';
import type { Council, Proposal } from '../lib/queries';
import { DocumentItem } from './documents';
import { Await, Note, Seats, Tag } from './kit';
import { seatName } from './warrant';

const KINDS = ['tax_authority', 'financial_regulator', 'court', 'law_enforcement'];

/** The papers behind an authority's proposal, checked against the hash on Stellar. */
function ProposalPapers({ values }: { values: unknown[] }) {
  const app = (values[1] ?? {}) as { name?: string; country?: string; kind?: number; dossier_hash?: string };
  const hash = String(app.dossier_hash ?? '').toLowerCase();
  const account = String(values[0]);
  const dossier = useQuery({
    queryKey: ['dossier', hash],
    queryFn: () => dossierOf(hash, { account, name: String(app.name), country: String(app.country), kind: KINDS[Number(app.kind)] }),
    retry: 1,
    staleTime: Infinity,
  });
  const docs = useDocuments({ kind: 'authority', orgId: dossier.data?.orgId }, Boolean(dossier.data));
  if (dossier.isError) return <Note tone="bad" title="The papers could not be checked">{(dossier.error as Error).message}</Note>;
  if (dossier.data === null) return <Note title="No papers were added in Warrant Desk for this proposal">Ask Warrant Desk for them before you vote.</Note>;
  const named = new Set(dossier.data?.documents);
  return (
    <div className="papers">
      <h4>Its papers</h4>
      <Await q={docs} what="The papers could not be loaded" lines={2}>
        {(all) => {
          const list = all.filter((d) => named.has(d.fingerprint));
          return (
            <>
              {list.map((d) => <DocumentItem key={d.id} d={d} />)}
              {list.length < named.size ? <Note tone="warn" title={`${named.size - list.length} of ${named.size} papers are missing`}>Ask Warrant Desk about them before you vote.</Note>
                : <p className="fine">These are the papers this proposal names on Stellar. They are encrypted: only Warrant Desk’s staff and the custodians can open them.</p>}
            </>
          );
        }}
      </Await>
    </div>
  );
}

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
      {tag === 'AccreditRequester' && (p.status === 'open' || p.status === 'queued') && <ProposalPapers values={values} />}
      <details><summary>Exact change on Stellar</summary><pre>{JSON.stringify({ [tag]: values }, null, 2)}</pre></details>
      {children}
    </article>
  );
}
