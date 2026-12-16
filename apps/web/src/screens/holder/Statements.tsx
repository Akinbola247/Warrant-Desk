import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { isEmbargoed, nameOf, recordsFor, requesterOf, selfExport } from '../../lib/backend';
import { date, money, range } from '../../lib/format';
import { download, toCsv, totals } from '../../lib/statement';
import { Hash, Icon, Note, Tag } from '../../ui/kit';
import { PhoneShell } from '../../ui/shell';
import { NoHolder, useHolder } from './common';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function lastDay(y: number, m: number) {
  return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
}

export default function HolderStatements() {
  const { s, me } = useHolder();
  const [year, setYear] = useState(2026);
  const [month, setMonth] = useState<number | 'all'>('all');
  const [exported, setExported] = useState<{ hash: string; n: number } | null>(null);
  const from = month === 'all' ? `${year}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const to = month === 'all' ? `${year}-12-31` : lastDay(year, month);
  const records = useMemo(() => (me ? recordsFor(s, me.id, from, to) : []), [s, me, from, to]);
  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;
  const tot = totals(records);
  const shared = s.warrants.filter((w) => w.subject === me.id && w.disclosure && !isEmbargoed(w));

  async function exportIt() {
    const { records: recs, hash } = await selfExport(me!.id, from, to);
    download(
      `statement-${me!.name.replace(/\s+/g, '-').toLowerCase()}-${from}-to-${to}.csv`,
      toCsv(recs, [`Warrant Desk statement for ${me!.name} (${me!.id})`, `Period ${from} to ${to}`, `SHA-256 ${hash}`]),
    );
    setExported({ hash, n: recs.length });
  }

  return (
    <PhoneShell
      side={
        <>
          <div className="card card-p stack-s small">
            <span className="lbl">Your own statements</span>
            <p className="muted">
              Your app decrypts your history with your passkey and builds the statement on your phone. No warrant, no custodians. Use it for your
              tax return or your accountant. Only you see the export in your log.
            </p>
          </div>
          <div className="card card-p stack-s small">
            <span className="lbl">Same records, same hash</span>
            <p className="muted">
              A statement's hash is the same no matter who builds it. If an authority received your March statement, the hash on the public log
              equals the hash of your own March export. You can check it under Public → Verify a statement.
            </p>
          </div>
        </>
      }
    >
      <h2>Statements</h2>
      <div className="row" style={{ gap: 8 }}>
        <select className="in" style={{ width: 110 }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
          {[2025, 2026].map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
        <select
          className="in grow"
          style={{ width: 'auto' }}
          value={month}
          onChange={(e) => setMonth(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          aria-label="Month"
        >
          <option value="all">Whole year (tax statement)</option>
          {MONTHS.map((m, i) => (
            <option key={m} value={i}>
              {m} {year}
            </option>
          ))}
        </select>
      </div>

      <div className="card">
        <div className="card-h">
          <span className="strong small">{range(from, to)}</span>
          <span className="xs muted">{records.length} payments</span>
        </div>
        <div style={{ padding: '0 16px' }}>
          {records.length === 0 && <p className="muted small" style={{ padding: '16px 0' }}>No payments in this period.</p>}
          {records.map((r) => (
            <div key={r.tx} className="list-item small">
              <div>
                <div className="strong">{nameOf(s, r.counterparty)}</div>
                <div className="xs muted">
                  {date(r.at)} · {r.memo}
                </div>
              </div>
              <span className="num strong" style={{ color: r.direction === 'in' ? 'var(--teal-d)' : undefined }}>
                {r.direction === 'in' ? '+' : '−'}
                {money(r.amount)}
              </span>
            </div>
          ))}
        </div>
        <div className="card-f small between">
          <span>In {money(tot.in)}</span>
          <span>Out {money(tot.out)}</span>
          <strong>Net {money(tot.net)}</strong>
        </div>
      </div>

      <button className="btn pri block" onClick={exportIt}>
        <Icon name="download" /> Export statement (CSV)
      </button>
      {exported && (
        <Note tone="ok" title={`Exported ${exported.n} records`}>
          <Hash value={exported.hash} label="SHA-256 of these records" />
        </Note>
      )}

      <div className="stack-s">
        <h3>Shared under a warrant</h3>
        {shared.length === 0 && <p className="muted small">None of your records have been disclosed.</p>}
        {shared.map((w) => (
          <Link key={w.id} to="/holder/access" className="card card-p stack-s" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="between">
              <strong className="small">Warrant #{w.id}</strong>
              <Tag tone="warn" icon="eye">
                {w.disclosure!.records} records shared
              </Tag>
            </div>
            <span className="small">{requesterOf(s, w.requesterId)?.name}</span>
            <span className="xs muted">{range(w.from, w.to)} · see exactly what they got</span>
          </Link>
        ))}
      </div>
    </PhoneShell>
  );
}
