import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { recordsFor, statementHash, useStore } from '../../lib/backend';
import { range } from '../../lib/format';
import { toCsv } from '../../lib/statement';
import type { StatementRecord } from '../../lib/types';
import { Hash, Icon, Note, PageHead } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Reads a statement CSV exported by Warrant Desk back into records. */
function parseStatement(text: string): StatementRecord[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  if (lines[0]?.startsWith('date,')) lines.shift();
  return lines.map((l) => {
    const [at, direction, counterparty, amount, memo, tx] = parseCsvLine(l);
    return { tx, at, direction: direction as 'in' | 'out', counterparty, amount: Math.abs(Number(amount)), memo: memo || undefined };
  });
}

export default function PublicVerify() {
  const s = useStore();
  const [params] = useSearchParams();
  const disclosed = s.warrants.filter((w) => w.disclosure);
  const [wid, setWid] = useState(Number(params.get('w')) || disclosed[0]?.id || 0);
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ hash: string; n: number; match: number | null } | null>(null);
  const [err, setErr] = useState('');
  const w = disclosed.find((x) => x.id === wid);

  async function verify() {
    setErr('');
    setResult(null);
    try {
      const recs = parseStatement(text);
      if (recs.length === 0 || recs.some((r) => !r.tx || Number.isNaN(r.amount))) throw new Error('That doesn’t look like a Warrant Desk statement CSV.');
      const hash = await statementHash(recs);
      const hit = s.warrants.find((x) => x.disclosure?.statementHash === hash);
      setResult({ hash, n: recs.length, match: hit ? hit.id : null });
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <RoleShell role="public">
      <PageHead
        title="Verify a statement"
        sub="Got a statement from a holder, an authority or a court file? Paste it. If its hash equals a disclosure hash on the log, it's exactly what the nodes released: not a row more or less, not one amount changed."
      />
      <div className="split">
        <div className="card">
          <div className="card-b stack">
            <label className="field">
              <span className="lbl">Statement CSV</span>
              <textarea className="in mono" style={{ minHeight: 220 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the CSV, or upload the file below" />
            </label>
            <div className="row">
              <input
                type="file"
                accept=".csv,text/csv,text/plain"
                aria-label="Upload statement CSV"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setText(await f.text());
                }}
              />
            </div>
            {err && <Note tone="bad">{err}</Note>}
            {result &&
              (result.match != null ? (
                <Note tone="ok" title={`Match: warrant #${result.match}`}>
                  These {result.n} records are exactly what was disclosed. <Link to={`/log/warrants/${result.match}`}>Open its public record</Link>.
                </Note>
              ) : (
                <Note tone="bad" title="No match">
                  These {result.n} records don't match any disclosure on the log. A row was added, removed or changed.
                </Note>
              ))}
            {result && <Hash label="Hash of what you pasted" value={result.hash} />}
          </div>
          <div className="card-f between">
            <span className="small muted">Hashing happens in your browser. Nothing is uploaded.</span>
            <button className="btn pri" disabled={!text.trim()} onClick={verify}>
              <Icon name="check" /> Verify
            </button>
          </div>
        </div>
        <aside className="stack">
          <div className="card card-p stack-s small">
            <span className="lbl">Demo: load a copy</span>
            <p className="muted">Pretend you are the holder and load your own export for a disclosed warrant's dates.</p>
            <select className="in" value={wid} onChange={(e) => setWid(Number(e.target.value))} aria-label="Warrant">
              {disclosed.map((x) => (
                <option key={x.id} value={x.id}>
                  Warrant #{x.id} · {range(x.from, x.to)}
                </option>
              ))}
            </select>
            <button
              className="btn sec sm"
              disabled={!w}
              onClick={() => {
                if (!w) return;
                setResult(null);
                setText(toCsv(recordsFor(s, w.subject, w.from, w.to), [`Holder's own export for ${w.from} to ${w.to}`]));
              }}
            >
              Load holder's copy
            </button>
            <p className="muted xs">Then change one amount in the text and verify again.</p>
          </div>
        </aside>
      </div>
    </RoleShell>
  );
}
