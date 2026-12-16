import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { accountOf, custodianOf, profileFor, requesterOf, scopeSummary, useStore, voteWarrant, warrantOf } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, dateTime, daysBetween, range, sha256Hex } from '../../lib/format';
import { Addr, ErrorNote, Hash, Icon, KV, Note, PageHead, Tag, TxLink, VoteDots, WarrantTag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function CustodianReview() {
  const { id } = useParams();
  const s = useStore();
  const w = warrantOf(s, Number(id));
  const me = custodianOf(s, s.session.custodianId);
  const [checks, setChecks] = useState([false, false, false]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [docOk, setDocOk] = useState<boolean | null>(null);

  useEffect(() => {
    if (!w?.docText) {
      setDocOk(null);
      return;
    }
    let live = true;
    sha256Hex(w.docText).then((h) => live && setDocOk(h === w.docHash));
    return () => {
      live = false;
    };
  }, [w?.docText, w?.docHash]);

  if (!w || !me)
    return (
      <RoleShell role="custodian">
        <PageHead title="Warrant not found" actions={<Link className="btn sec" to="/custodian">Back</Link>} />
      </RoleShell>
    );

  const r = requesterOf(s, w.requesterId)!;
  const subj = accountOf(s, w.subject);
  const profile = subj ? profileFor(s, subj.country) : undefined;
  const rule = profile?.rules[r.kind];
  const days = daysBetween(w.from, w.to);
  const myVote = [...w.approvals, ...w.rejections].find((a) => a.custodianId === me.id);
  const canVote = w.status === 'pending' && !myVote && me.status === 'active';

  async function vote(v: 'approve' | 'reject') {
    setErr(null);
    setBusy(true);
    try {
      await voteWarrant(me!.id, w!.id, v, note);
      setNote('');
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const CHECKS = [
    'The document is genuine and names this account or its holder',
    `The date range is no wider than the document needs (${days} days)`,
    `The reason fits ${r.name}'s mandate: ${r.mandate.toLowerCase()}`,
  ];

  return (
    <RoleShell role="custodian">
      <PageHead
        crumb={
          <Link to="/custodian" className="crumb">
            <Icon name="back" size={14} /> Inbox
          </Link>
        }
        title={`Warrant #${w.id}`}
        sub={`${r.name} · ${w.basis} · ref ${w.reference}`}
        actions={<WarrantTag w={w} />}
      />
      <div className="split">
        <div className="stack-l">
          <section className="card card-p stack">
            <h3>The request</h3>
            <KV
              rows={[
                ['Authority', <span>{r.name} <Tag tone="ok">Accredited</Tag></span>],
                ['Its scope', scopeSummary(s, r)],
                ['Account', <Addr id={w.subject} />],
                ['Resident in', subj ? countryName(subj.country) : '—'],
                ['Date range', <span>{range(w.from, w.to)} · <strong>{days} days</strong>{rule?.maxWindowDays ? ` (limit ${rule.maxWindowDays})` : ''}</span>],
                ['Embargo', w.embargoUntil ? `Holder told on ${date(w.embargoUntil)} (limit ${rule?.maxEmbargoDays} days)` : 'None'],
                ['Filed', <span>{dateTime(w.filedAt)} · <TxLink tx={w.filedTx} /></span>],
              ]}
            />
          </section>

          <section className="card">
            <div className="card-h">
              <h3>Legal-basis document</h3>
              {!w.docHash ? <Tag tone="bad">None attached</Tag> : docOk == null ? <Tag>Hash on-chain</Tag> : <Tag tone={docOk ? 'ok' : 'bad'} icon={docOk ? 'check' : 'x'}>{docOk ? 'Matches the on-chain hash' : 'Does not match the on-chain hash'}</Tag>}
            </div>
            <div className="card-b stack">
              {w.docText ? (
                <pre className="hash" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                  {w.docText}
                </pre>
              ) : (
                <p className="muted small">{w.docHash ? 'Delivered to your node off-chain.' : 'The authority did not attach a document.'}</p>
              )}
              {w.docHash && <Hash label="SHA-256 on-chain" value={w.docHash} />}
            </div>
          </section>

          {canVote && (
            <section className="card">
              <div className="card-h">
                <h3>Your decision</h3>
                <span className="xs muted">Signed with your passkey · on the public log with your name</span>
              </div>
              <div className="card-b stack">
                {CHECKS.map((c, i) => (
                  <label key={i} className="check small">
                    <input type="checkbox" checked={checks[i]} onChange={(e) => setChecks(checks.map((x, j) => (j === i ? e.target.checked : x)))} />
                    <span>{c}</span>
                  </label>
                ))}
                <label className="field">
                  <span className="lbl">Note (public)</span>
                  <textarea className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Valid audit notice; range matches the notice." />
                </label>
                <ErrorNote error={err} />
              </div>
              <div className="card-f between">
                <button className="btn dng" disabled={busy || note.trim().length < 4} onClick={() => vote('reject')} title="A reason is required to reject">
                  <Icon name="x" /> Reject
                </button>
                <button className="btn pri" disabled={busy || !checks.every(Boolean)} onClick={() => vote('approve')}>
                  <Icon name="check" /> Approve
                  {w.approvals.length === 1 ? ' · this releases the records' : ''}
                </button>
              </div>
            </section>
          )}

          {w.status === 'disclosed' && w.disclosure && (
            <Note tone="ok" title={`Disclosed · ${w.disclosure.records} records`}>
              2 of 3 approved on {dateTime(w.disclosure.at)}. Your node released its part of the key for {range(w.from, w.to)} only, and the statement
              went to {r.name}. {w.embargoUntil ? `The holder will be told on ${date(w.embargoUntil)}.` : 'The holder has been told.'} You don't see
              the statement.
            </Note>
          )}
          {w.status === 'rejected' && <Note tone="bad" title="Closed: rejected by 2 of 3">Nothing was decrypted.</Note>}
        </div>

        <aside className="stack">
          <div className="card card-p stack-s">
            <div className="between">
              <span className="lbl">Council votes</span>
              <VoteDots yes={w.approvals.length} no={w.rejections.length} />
            </div>
            {s.custodians
              .filter((c) => c.status === 'active')
              .map((c) => {
                const a = w.approvals.find((x) => x.custodianId === c.id);
                const n = w.rejections.find((x) => x.custodianId === c.id);
                return (
                  <div key={c.id} className="list-item small">
                    <span>
                      <strong>{c.name}</strong>
                      {c.id === me.id && <span className="muted"> (you)</span>}
                      <br />
                      <span className="xs muted">{a?.note ?? n?.note ?? ''}</span>
                    </span>
                    {a ? <Tag tone="ok">Approved</Tag> : n ? <Tag tone="bad">Rejected</Tag> : <Tag>Waiting</Tag>}
                  </div>
                );
              })}
          </div>
          <div className="card card-p stack-s small">
            <span className="lbl">What you can't see</span>
            <p className="muted">The holder's name, balance and payments. The warrant names an address; the operator keeps identities.</p>
          </div>
          <Note tone="info" title="Try it">
            Approve here, then switch “Signed in as” to a second custodian and approve again. On the second approval the records are released.
          </Note>
        </aside>
      </div>
    </RoleShell>
  );
}
