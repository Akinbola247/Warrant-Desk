import { useMemo } from 'react';
import { useCouncil, useProposals, useRequesters } from '../../lib/queries';
import { proposalTitle } from '../../lib/describe';
import { ago, dateTime, unixDateTime } from '../../lib/format';
import { AccountLink, Banner, Empty, Hash, Icon, Loading, PageHead, ProposalTag, Quorum, Tag } from '../../ui/kit';

const PHASE = { forming: ['warn', 'Forming'], active: ['ok', 'Active'], resharing: ['info', 'Refreshing shares'] } as const;

export default function CouncilPage() {
  const council = useCouncil();
  const proposals = useProposals();
  const requesters = useRequesters();
  const names = useMemo(() => new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r.name])), [requesters.data]);
  if (council.isLoading) return <Loading />;
  const c = council.data;
  if (!c) return <Empty icon="alert" title="The council could not be read from the chain" />;
  const [tone, label] = PHASE[c.phase];
  const independent = c.seats.filter((s) => s.custodian?.independent).length;
  return (
    <div className="stack-l">
      <PageHead
        title="Custodian council"
        sub="Three custodians hold shares of the auditor key. Any two together can open the transactions a warrant covers; no one, including the operator, can do it alone."
        meta={<Tag tone={tone}>{label}{c.phase !== 'forming' && ` · epoch ${c.epoch}`}</Tag>}
      />
      {c.phase === 'forming' && (
        <Banner tone="warn" icon="hourglass" title="The council is not active yet">
          The operator fills seats while the council forms. Once three custodians accept and run their nodes, they generate the auditor key together; after that a seat changes only by a two-of-three vote and a timelock.
        </Banner>
      )}

      <div className="stats">
        <div className="stat"><span className="k"><Icon name="key" size={14} />Threshold</span><span className="v">2 of 3</span><span className="h">Custodians needed to approve or disclose</span></div>
        <div className="stat"><span className="k"><Icon name="shield" size={14} />Independent seats</span><span className="v">{independent} of 3</span><span className="h">At least two must be independent of the operator</span></div>
        <div className="stat"><span className="k"><Icon name="refresh" size={14} />Key epoch</span><span className="v">{c.epoch}</span><span className="h">Rises each time shares are refreshed</span></div>
      </div>

      <div className="seat-grid">
        {c.seats.map((s) => (
          <div key={s.seat} className="card card-p stack-s">
            <div className="between"><span className="lbl">Seat {s.seat}</span>{s.custodian ? (s.custodian.accepted ? <Tag tone="ok" icon="check">Accepted</Tag> : <Tag tone="warn" icon="clock">Awaiting acceptance</Tag>) : <Tag>Vacant</Tag>}</div>
            {s.custodian ? (
              <>
                <h3>{s.custodian.name}</h3>
                <div className="row-s">{s.custodian.independent ? <Tag tone="info">Independent</Tag> : <Tag tone="mut">Operator-run</Tag>}{s.custodian.key_share ? <Tag tone="ok" icon="key">Key share posted</Tag> : <Tag>No key share yet</Tag>}</div>
                <dl className="kv" style={{ gridTemplateColumns: '80px minmax(0,1fr)', fontSize: 13, marginTop: 6 }}>
                  <dt>Account</dt><dd><AccountLink id={s.custodian.account} /></dd>
                  <dt>Node</dt><dd className="mono">{s.custodian.node.slice(0, 6)}…{s.custodian.node.slice(-4)}</dd>
                  {s.nodeUrl && <><dt>Endpoint</dt><dd><a href={`${s.nodeUrl}/status`} target="_blank" rel="noreferrer">{new URL(s.nodeUrl).host} <Icon name="external" size={11} /></a></dd></>}
                </dl>
              </>
            ) : <p className="muted small">No custodian seated.</p>}
          </div>
        ))}
      </div>
      {c.auditorKey && <Hash label="Auditor public key (Grumpkin)" value={c.auditorKey} />}

      <section className="card">
        <div className="card-h"><div className="grow"><h3>Proposals</h3><p>Every governance change: two of three custodians approve, then a timelock runs before it takes effect.</p></div></div>
        {!proposals.data?.proposals.length ? <Empty icon="inbox" title="No proposals yet" /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Proposal</th><th>Action</th><th>Custodians</th><th>Status</th><th className="right">Opened</th></tr></thead>
              <tbody>
                {proposals.data.proposals.map((p) => {
                  const yes = p.votes.filter((v) => v.approve).length;
                  return (
                    <tr key={p.id}>
                      <th>#{p.id}</th>
                      <td>{proposalTitle(p.action, names)}{p.votes.some((v) => v.note) && <span className="sub">{p.votes.filter((v) => v.note).map((v) => `Seat ${v.seat}: “${v.note}”`).join(' · ')}</span>}</td>
                      <td><Quorum yes={yes} no={p.votes.length - yes} /></td>
                      <td><ProposalTag status={p.status} />{p.status === 'queued' && p.executableAt && <span className="sub">from {unixDateTime(p.executableAt)}</span>}</td>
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
