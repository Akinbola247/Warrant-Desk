import { useState } from 'react';
import { Link } from 'react-router-dom';
import { publicLog, subjectHidden, useStore, warrantOf } from '../../lib/backend';
import { date, dateTime, short } from '../../lib/format';
import type { LogKind } from '../../lib/types';
import { Icon, PageHead, Tag, TxLink, type Tone } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

const GROUPS: { id: string; label: string; kinds: LogKind[] }[] = [
  { id: 'all', label: 'All', kinds: [] },
  { id: 'warrants', label: 'Warrants', kinds: ['warrant_filed', 'warrant_approved', 'warrant_rejected', 'disclosure'] },
  { id: 'refused', label: 'Refusals', kinds: ['request_refused', 'contract_rejected'] },
  { id: 'council', label: 'Accreditation & council', kinds: ['requester_proposed', 'requester_vote', 'requester_accredited', 'custodian_candidate'] },
  { id: 'deny', label: 'Deny list', kinds: ['deny_added'] },
];

const KIND: Record<LogKind, [string, Tone]> = {
  warrant_filed: ['Filed', 'info'],
  warrant_approved: ['Approved', 'ok'],
  warrant_rejected: ['Rejected', 'bad'],
  disclosure: ['Disclosed', 'warn'],
  request_refused: ['Refused by nodes', 'bad'],
  contract_rejected: ['Refused by contract', 'bad'],
  requester_applied: ['Applied', 'mut'],
  requester_proposed: ['Proposed', 'mut'],
  requester_vote: ['Council vote', 'mut'],
  requester_accredited: ['Accredited', 'ok'],
  custodian_candidate: ['Council', 'mut'],
  deny_added: ['Deny list', 'bad'],
  self_export: ['Self-export', 'mut'],
};

export default function PublicLog() {
  const s = useStore();
  const [g, setG] = useState('all');
  const all = publicLog(s);
  const group = GROUPS.find((x) => x.id === g)!;
  const rows = group.kinds.length ? all.filter((e) => group.kinds.includes(e.kind)) : all;

  return (
    <RoleShell role="public">
      <PageHead
        title="Transparency log"
        sub="Every warrant, vote, disclosure and refusal for Harbor's confidential USDC, read straight from Stellar events. No names of account holders, ever."
      />
      <div className="grid4" style={{ marginBottom: 24 }}>
        <div className="card card-p stat">
          <div className="v">{s.warrants.length}</div>
          <div className="k">warrants filed</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{s.warrants.filter((w) => w.status === 'disclosed').length}</div>
          <div className="k">disclosed after 2 of 3</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{s.warrants.filter((w) => w.status === 'rejected').length}</div>
          <div className="k">rejected by custodians</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{all.filter((e) => e.kind === 'request_refused' || e.kind === 'contract_rejected').length}</div>
          <div className="k">refused by contract or nodes</div>
        </div>
      </div>

      <div className="between" style={{ marginBottom: 12 }}>
        <div className="pill-nav" role="tablist">
          {GROUPS.map((x) => (
            <button key={x.id} role="tab" aria-selected={g === x.id} className={g === x.id ? 'active' : ''} onClick={() => setG(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        <Link to="/log/verify" className="btn sec sm">
          <Icon name="check" size={15} /> Verify a statement
        </Link>
      </div>

      <section className="card scroll-x">
        <table className="t">
          <thead>
            <tr>
              <th>When</th>
              <th>Event</th>
              <th>What happened</th>
              <th>Account</th>
              <th>By</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const hidden = subjectHidden(s, e);
              const w = e.warrantId != null ? warrantOf(s, e.warrantId) : undefined;
              const subj = e.subject ?? w?.subject;
              const [label, tone] = KIND[e.kind];
              return (
                <tr key={e.id}>
                  <td className="nowrap small">{dateTime(e.at)}</td>
                  <td>
                    <Tag tone={tone}>{label}</Tag>
                  </td>
                  <th>
                    {e.warrantId != null ? <Link to={`/log/warrants/${e.warrantId}`}>{e.title}</Link> : e.title}
                    <div className="xs muted" style={{ fontWeight: 400 }}>
                      {e.detail}
                    </div>
                  </th>
                  <td className="nowrap">
                    {!subj ? (
                      <span className="faint">—</span>
                    ) : hidden ? (
                      <Tag icon="lock">Hidden until {date(w!.embargoUntil!)}</Tag>
                    ) : (
                      <span className="mono">{short(subj)}</span>
                    )}
                  </td>
                  <td className="small">{e.actor}</td>
                  <td>
                    <TxLink tx={e.tx} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </RoleShell>
  );
}
