import { useState } from 'react';
import { decideReview, useStore } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { dateTime, short } from '../../lib/format';
import type { ReviewCase } from '../../lib/types';
import { Empty, KV, Note, PageHead, ReviewTag, Tag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

function checkTag(label: string, v?: string) {
  if (!v) return null;
  const good = v === 'pass' || v === 'clear';
  return (
    <Tag key={label} tone={good ? 'ok' : v === 'missing' ? 'warn' : 'bad'}>
      {label}: {v.replace('_', ' ')}
    </Tag>
  );
}

export default function OperatorOnboarding() {
  const s = useStore();
  const [filter, setFilter] = useState<'all' | 'kyc' | 'kyb'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const cases = [...s.reviews].filter((r) => filter === 'all' || r.kind === filter).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  const queue = cases.filter((r) => r.status === 'pending_review');
  const done = cases.filter((r) => r.status !== 'pending_review');
  const open = s.reviews.find((r) => r.id === openId) ?? queue[0];
  const auto = s.reviews.filter((r) => r.decidedBy === 'rules').length;

  return (
    <RoleShell role="operator">
      <PageHead
        title="KYC / KYB reviews"
        sub="Every holder and business is checked once, by Harbor. Clean personal cases are approved by rules; screening hits and all businesses come here."
        actions={
          <div className="pill-nav" role="tablist">
            {(['all', 'kyc', 'kyb'] as const).map((f) => (
              <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)} role="tab" aria-selected={filter === f}>
                {f === 'all' ? 'All' : f.toUpperCase()}
              </button>
            ))}
          </div>
        }
      />
      <div className="split">
        <div className="stack-l">
          <section className="card">
            <div className="card-h">
              <h3>Needs a human · {queue.length}</h3>
            </div>
            {queue.length === 0 ? (
              <Empty>Queue is empty. Sign up as “Viktor Orlov” in the holder app to create a screening hit.</Empty>
            ) : (
              <table className="t">
                <tbody>
                  {queue.map((r) => (
                    <tr key={r.id} className="click" onClick={() => setOpenId(r.id)} aria-selected={open?.id === r.id}>
                      <th>
                        {r.name} <Tag>{r.kind.toUpperCase()}</Tag>
                        <div className="xs muted">
                          {countryName(r.country)} · {dateTime(r.submittedAt)}
                        </div>
                      </th>
                      <td>
                        <div className="row-s">
                          {checkTag('ID', r.checks.document)}
                          {checkTag('Selfie', r.checks.liveness)}
                          {checkTag('Screening', r.checks.sanctions)}
                          {checkTag('Owners', r.checks.ubo)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="card scroll-x">
            <div className="card-h">
              <h3>Decided</h3>
              <span className="xs muted">{auto} approved automatically by rules</span>
            </div>
            <table className="t">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Country</th>
                  <th>Type</th>
                  <th>Tier</th>
                  <th>Decided by</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {done.map((r) => (
                  <tr key={r.id} className="click" onClick={() => setOpenId(r.id)}>
                    <th>{r.name}</th>
                    <td>{countryName(r.country)}</td>
                    <td>{r.kind.toUpperCase()}</td>
                    <td>{r.tier}</td>
                    <td>{r.decidedBy === 'rules' ? <Tag tone="info">Rules</Tag> : r.decidedBy}</td>
                    <td>
                      <ReviewTag status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <aside className="stack">{open ? <CaseCard r={open} note={note} setNote={setNote} /> : <Empty>Select a case.</Empty>}</aside>
      </div>
    </RoleShell>
  );
}

function CaseCard({ r, note, setNote }: { r: ReviewCase; note: string; setNote: (v: string) => void }) {
  return (
    <div className="card">
      <div className="card-h">
        <div>
          <h3>{r.name}</h3>
          <span className="xs muted">
            {r.kind === 'kyc' ? 'Person' : 'Business'} · <span className="mono">{short(r.accountId)}</span>
          </span>
        </div>
        <ReviewTag status={r.status} />
      </div>
      <div className="card-b stack">
        <div className="row-s">
          {checkTag('ID', r.checks.document)}
          {checkTag('Selfie', r.checks.liveness)}
          {checkTag('Screening', r.checks.sanctions)}
          {checkTag('Address', r.checks.address)}
          {checkTag('Owners', r.checks.ubo)}
        </div>
        {r.note && <Note tone={r.status === 'pending_review' ? 'warn' : 'mut'}>{r.note}</Note>}
        <KV rows={[['Country', countryName(r.country)], ['Submitted', dateTime(r.submittedAt)], ...r.details.map((d) => [d.label, d.value] as [string, string])]} />
        {r.status === 'pending_review' ? (
          <>
            <label className="field">
              <span className="lbl">Reviewer note</span>
              <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Date of birth differs from the listed person; not a match." />
            </label>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <button
                className="btn dng"
                onClick={() => {
                  decideReview(r.id, 'rejected', note);
                  setNote('');
                }}
              >
                Reject
              </button>
              <button
                className="btn pri"
                onClick={() => {
                  decideReview(r.id, 'approved', note);
                  setNote('');
                }}
              >
                Approve and bind to auditor key
              </button>
            </div>
          </>
        ) : (
          <span className="xs muted">
            Decided {r.decidedAt ? dateTime(r.decidedAt) : ''} by {r.decidedBy === 'rules' ? 'automatic rules' : r.decidedBy}
          </span>
        )}
        <span className="xs muted">Identity data stays with Harbor, encrypted. On-chain: only “verified” on the allow list and the auditor-key binding.</span>
      </div>
    </div>
  );
}
