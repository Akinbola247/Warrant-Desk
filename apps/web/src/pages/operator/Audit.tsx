import { useMemo, useState } from 'react';
import { dateTime, short } from '../../lib/format';
import { useOrgContext } from '../../lib/useOrg';
import { Await, Btn, Empty, Head, TextField } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { useOpAudit, useOpOrgs } from './api';

interface Entry { id: number; action: string; target: string | null; detail: unknown; at: string; actor_email: string | null }
const PROPOSED: Record<string, string> = { accredit: 'that an authority may file warrants', setProfile: 'a rule set', assignCountry: 'rules for a country', replaceCustodian: 'a new custodian for a seat', refreshShares: 'refreshing the key shares' };

const PAPER: Record<string, string> = { order: 'the signed order behind a warrant', business: 'a registration paper', authority: 'an authority’s paper' };

/** One recorded action as a sentence that follows the person's name. */
function did(e: Entry, orgs: Map<string, string>): string {
  const d = (e.detail && typeof e.detail === 'object' ? e.detail : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const org = orgs.get(s(d.orgId ?? d.org)) ?? orgs.get(e.target ?? '') ?? 'an organization';
  const account = e.target ? short(e.target, 5, 4) : 'an account';
  const why = s(d.reason) && `. Reason: “${s(d.reason)}”`;
  switch (e.action) {
    case 'user.registered': return 'created their Warrant Desk sign-in';
    case 'organization.created': return `added ${s(d.legalName) || org}`;
    case 'organization.name': return `changed the legal name of ${s(d.from)} to ${s(d.to)}`;
    case 'invitation.created': return `invited ${s(d.email)} to ${org} as ${s(d.role)}`;
    case 'invitation.accepted': return `joined ${org}`;
    case 'business.submitted': return `sent the business details of ${org}`;
    case 'business.approved': return `verified ${org}`;
    case 'business.returned': return `sent back the business details of ${org}${s(d.note) && `. Note: “${s(d.note)}”`}`;
    case 'identity.requested': return `asked the compliance desk to verify them${s(d.country) && `, with a document from ${s(d.country)}`}`;
    case 'identity.approved': return `verified the identity of ${s(d.email) || 'a person'}`;
    case 'identity.returned': return `sent back the identity request of ${s(d.email) || 'a person'}${s(d.note) && `. Note: “${s(d.note)}”`}`;
    case 'account.provisioned': return `created the account of ${org}`;
    case 'account.access_granted': return `gave someone signing access at ${org}`;
    case 'account.access_removed': return `removed someone’s signing access at ${org}`;
    case 'account.denied': return `blocked account ${account}${s(d.requestId) ? ', as an authority asked' : ''}${why}`;
    case 'block.requested': return `asked Warrant Desk to block account ${account}, named in warrant #${s(d.warrant)}${why}`;
    case 'block.declined': return `declined the request to block account ${account} (warrant #${s(d.warrant)})${s(d.answer) && `. Answer: “${s(d.answer)}”`}`;
    case 'block.withdrawn': return 'withdrew a request to block an account';
    case 'account.undenied': return `unblocked account ${account}${why}`;
    case 'requester.suspended': return `suspended the authority with account ${account}${why}`;
    case 'custodian.node_registered': return `switched on the node of ${org}`;
    case 'custodian.seated': return `gave seat ${s(d.seat)} to ${org}`;
    case 'proposal.created': return `proposed ${PROPOSED[s(d.type)] ?? 'a change'} (proposal #${e.target})`;
    case 'proposal.executed': return `applied proposal #${e.target}`;
    case 'document.added': return `added ${PAPER[s(d.kind)] ?? 'a document'} for ${org}`;
    case 'document.opened': return `opened ${PAPER[s(d.kind)] ?? 'a document'} of ${org}`;
    case 'document.removed': return `removed ${PAPER[s(d.kind)] ?? 'a document'} of ${org}`;
    case 'order.requested': return `asked ${org} to share the signed order of warrant #${s(d.warrant)}`;
    case 'document.shared': return `shared a document with ${s(d.shared)} more ${d.shared === 1 ? 'passkey' : 'passkeys'}`;
    case 'profile.name': return `changed a legal name from ${s(d.from)} to ${s(d.to)}`;
    case 'faucet.drip': return `took test USDC for account ${account}`;
    default: return e.action.startsWith('proposal.cancel') ? `withdrew proposal #${e.target}` : e.action.replace(/[._]/g, ' ');
  }
}

export default function Audit() {
  const ctx = useOrgContext();
  const audit = useOpAudit();
  const orgs = useOpOrgs().data?.organizations;
  const names = useMemo(() => new Map((orgs ?? []).map((o) => [o.id, o.legal_name])), [orgs]);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  if (ctx?.org.kind !== 'operator') return <NotFound />;
  return (
    <>
      <Head title="Staff activity" sub="What was done through Warrant Desk’s own systems, and by whom. Only staff can see this page." />
      <Await q={audit} what="The activity could not be loaded" lines={8}>
        {({ entries }) => {
          if (!entries.length) return <Empty icon="log" title="No activity yet">Every action taken in this workspace is recorded here.</Empty>;
          const needle = q.trim().toLowerCase();
          const list = entries.map((e) => ({ e, text: did(e, names) })).filter(({ e, text }) => !needle || `${text} ${e.actor_email ?? ''} ${e.action} ${e.target ?? ''} ${JSON.stringify(e.detail)}`.toLowerCase().includes(needle));
          return (
            <>
              <div className="filters"><TextField label="Search" mode="search" placeholder="A person, organization or action" value={q} onChange={setQ} /></div>
              {list.length ? (
                <ul className="feed">
                  {(all ? list : list.slice(0, 50)).map(({ e, text }) => (
                    <li key={e.id}><time dateTime={e.at}>{dateTime(e.at)}</time><div><p><b>{e.actor_email ?? 'The system'}</b> {text}</p><details><summary>Raw record</summary><pre>{JSON.stringify({ action: e.action, target: e.target, detail: e.detail }, null, 2)}</pre></details></div></li>
                  ))}
                </ul>
              ) : <Empty icon="search" title="Nothing matches" action={<Btn onClick={() => setQ('')}>Clear search</Btn>} />}
              {!all && list.length > 50 && <div className="acts"><Btn onClick={() => setAll(true)}>Show all {list.length}</Btn></div>}
            </>
          );
        }}
      </Await>
    </>
  );
}
