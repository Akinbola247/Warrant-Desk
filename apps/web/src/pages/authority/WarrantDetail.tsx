import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { type Statement, collect, statementCsv } from '../../lib/disclosure';
import { revealSubject, withdrawWarrant } from '../../lib/registry';
import { type Warrant, useCouncil, useWarrants } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { short, unixDate, unixDateTime, usdc } from '../../lib/format';
import { Banner, Dialog, Empty, ErrorNote, Field, Icon, Loading, Note, PageHead, Spinner, Tag, TxLink, WarrantTag, useAction } from '../../ui/kit';
import { Instrument, SeatDecisions, WarrantLifecycle, WarrantTimeline } from '../../ui/warrant';
import { api } from '../../lib/client';

function StatementView({ s }: { s: Statement }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([statementCsv(s)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `warrant-${s.warrant}-statement.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const totalIn = s.lines.filter((l) => l.kind === 'received').reduce((t, l) => t + l.amount, 0n);
  const totalOut = s.lines.filter((l) => l.kind !== 'received').reduce((t, l) => t + l.amount, 0n);
  return (
    <section className="card">
      <div className="card-h">
        <div className="grow">
          <h3 className="row-s"><Icon name="unlock" size={16} color="var(--brand)" />Disclosed statement</h3>
          <p>{s.lines.length} transactions · {unixDate(s.from)} – {unixDate(s.to)} · verified with custodians {s.seats.join(' and ')}</p>
        </div>
        <button className="btn sm sec" onClick={download}><Icon name="download" size={14} />Export CSV</button>
      </div>
      {s.lines.length > 0 && (
        <div className="stats" style={{ border: 0, borderBottom: '1px solid var(--line)', borderRadius: 0, boxShadow: 'none' }}>
          <div className="stat"><span className="k">Received</span><span className="v" style={{ fontSize: 20 }}>{usdc(totalIn)}</span></div>
          <div className="stat"><span className="k">Sent and withdrawn</span><span className="v" style={{ fontSize: 20 }}>{usdc(totalOut)}</span></div>
          <div className="stat"><span className="k">Transactions</span><span className="v" style={{ fontSize: 20 }}>{s.lines.length}</span></div>
        </div>
      )}
      {!s.lines.length ? (
        <Empty icon="doc" title="No transactions in scope">The account made no transfers or withdrawals in this period.</Empty>
      ) : (
        <div className="scroll-x">
          <table className="t">
            <thead><tr><th>Time</th><th>Kind</th><th>Counterparty</th><th className="right">Amount</th><th className="right">Balance after</th><th>Transaction</th></tr></thead>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.id}>
                  <td className="small nowrap">{unixDateTime(l.at)}</td>
                  <td><Tag tone={l.kind === 'received' ? 'ok' : l.kind === 'sent' ? 'info' : 'mut'}>{l.kind}</Tag></td>
                  <td className="mono">{l.counterparty ? short(l.counterparty, 4, 4) : '—'}</td>
                  <td className="right num" style={{ color: 'var(--text)', fontWeight: 500 }}>{l.kind === 'received' ? '' : '−'}{usdc(l.amount)}</td>
                  <td className="right num">{l.balanceAfter === undefined ? '—' : usdc(l.balanceAfter)}</td>
                  <td><TxLink tx={l.tx} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-f">
        Every amount was opened with two custodians’ verified proofs and checked against the commitment in its transaction. Scope{' '}
        <span className="mono">{s.scopeHash.slice(0, 24)}…</span> matches both custodians’ on-chain attestations.
      </div>
    </section>
  );
}

export default function WarrantDetail() {
  const { id } = useParams();
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const warrants = useWarrants();
  const council = useCouncil();
  const [subject, setSubject] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const w = warrants.data?.warrants.find((x) => x.id === Number(id));

  const refresh = async () => {
    const r = await api<{ warrants: Warrant[] }>('/public/warrants');
    qc.setQueryData(['warrants'], r);
    return r.warrants.find((x) => x.id === Number(id));
  };
  const open = useAction(async () => {
    setSteps([]);
    setStatement(await collect(ctx!.account!, w!, council.data!, w!.subject.named ?? w!.revealed ?? subject.trim(), refresh, (s) => setSteps((p) => [...p, s])));
    await refresh();
  });
  const withdraw = useAction(async () => {
    await withdrawWarrant(ctx!.account!, w!.id);
    await refresh();
    setConfirmWithdraw(false);
  });
  const reveal = useAction(async () => {
    await revealSubject(ctx!.account!, w!.id, subject.trim(), w!.docHash);
    await refresh();
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (warrants.isLoading || council.isLoading) return <Loading />;
  if (!w) return <Empty icon="doc" title={`Warrant #${id} is not on the log`} />;
  const ours = w.requester === ctx.account?.address;
  const needsSubject = Boolean(w.subject.sealed && !w.revealed);
  const canCollect = (w.status === 'approved' || w.status === 'disclosed') && ours && ctx.canSign;

  return (
    <div className="stack-l">
      <PageHead
        crumb={<Link className="crumb" to={`/org/${ctx.org.id}/warrants`}><Icon name="back" size={14} />Warrants</Link>}
        title={`Warrant #${w.id}`}
        meta={<WarrantTag status={w.status} />}
        sub={w.reference}
        actions={ours && ctx.canSign && w.status === 'pending' ? <button className="btn dng" onClick={() => setConfirmWithdraw(true)}><Icon name="back" size={15} />Withdraw</button> : undefined}
      />

      <section className="card card-p"><WarrantLifecycle w={w} /></section>

      {!ours && <Banner tone="warn" icon="alert" title="Not filed by your authority">You can read this warrant, as anyone can, but not act on it.</Banner>}
      {ours && !ctx.canSign && <Banner tone="warn" icon="key" title="You can’t sign for your authority yet">The officer who created the authority’s account can give you access on the organization page. A disclosure opens only with the passkey of the officer who filed the warrant.</Banner>}

      {canCollect && (
        <section className="card" style={{ borderColor: 'var(--brand-200)', boxShadow: '0 0 0 3px var(--brand-50)' }}>
          <div className="card-b stack">
            <div className="between">
              <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <span className="ic-tile brand"><Icon name="key" size={18} /></span>
                <div className="stack-xs">
                  <b>{w.status === 'approved' ? 'Collect the disclosure' : 'Open the disclosure again'}</b>
                  <span className="small muted">
                    {w.status === 'approved' && w.expiresAt ? <>Usable until <b>{unixDateTime(w.expiresAt)}</b>. </> : ''}
                    Your browser asks two custodian nodes, verifies their proofs and opens the amounts. Nothing passes through the operator.
                  </span>
                </div>
              </div>
              <button className="btn pri" onClick={() => open.run()} disabled={open.busy || (needsSubject && !subject.trim())}>
                {open.busy ? <Spinner /> : <Icon name="unlock" size={16} />} {open.busy ? 'Working…' : 'Collect and open'}
              </button>
            </div>
            {needsSubject && (
              <Field label="Account under seal" htmlFor="sealed-subject" help="Needed to collect. It is checked against the commitment published at filing.">
                <input id="sealed-subject" className="in mono" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="C… or G…" />
              </Field>
            )}
            {steps.length > 0 && (
              <ul className="progress-list">
                {steps.map((s, i) => {
                  const done = i < steps.length - 1 || Boolean(statement);
                  return <li key={i}>{done ? <Icon name="checkCircle" size={15} color="var(--ok)" /> : <Spinner />} {s}</li>;
                })}
              </ul>
            )}
            <ErrorNote error={open.error} />
          </div>
        </section>
      )}

      {ours && ctx.canSign && needsSubject && w.status !== 'withdrawn' && (
        <section className="card card-p stack-s">
          <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <span className="ic-tile dark"><Icon name="lock" size={17} /></span>
            <div className="stack-xs grow">
              <b>Unseal early</b>
              <span className="small muted">Publishes the account and notifies its holder. Do this as soon as secrecy is no longer needed; it happens anyway on {unixDate(w.embargoUntil)}.</span>
            </div>
          </div>
          {!canCollect && (
            <Field label="Account under seal" htmlFor="sealed-subject-2">
              <input id="sealed-subject-2" className="in mono" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="C… or G…" />
            </Field>
          )}
          <div><button className="btn sec" onClick={() => reveal.run()} disabled={reveal.busy || !subject.trim()}>{reveal.busy ? 'Unsealing…' : 'Unseal now'}</button></div>
          <ErrorNote error={reveal.error} />
        </section>
      )}

      {statement && <StatementView s={statement} />}

      <div className="split">
        <Instrument w={w} />
        <div className="stack">
          <SeatDecisions w={w} council={council.data} />
          <WarrantTimeline w={w} council={council.data} />
        </div>
      </div>

      {confirmWithdraw && (
        <Dialog
          title={`Withdraw warrant #${w.id}?`}
          sub="The withdrawal is published on the transparency log and cannot be undone. Nothing will be disclosed."
          icon="alert"
          tone="bad"
          onClose={() => setConfirmWithdraw(false)}
          footer={<><button className="btn sec" onClick={() => setConfirmWithdraw(false)}>Keep it</button><button className="btn dng-solid" onClick={() => withdraw.run()} disabled={withdraw.busy}>{withdraw.busy ? 'Withdrawing…' : 'Withdraw warrant'}</button></>}
        >
          <Note tone="mut">You confirm with your passkey. To ask again later, file a new warrant.</Note>
          <ErrorNote error={withdraw.error} />
        </Dialog>
      )}
    </div>
  );
}
