import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { accessFeed, nameOf, profileFor, recordsFor, requesterOf, statementHash } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, dateTime, money, range } from '../../lib/format';
import type { LogEntry, State, Warrant } from '../../lib/types';
import { Icon, Note, Tag, WarrantTag } from '../../ui/kit';
import { PhoneShell } from '../../ui/shell';
import { NoHolder, useHolder } from './common';

export default function HolderAccess() {
  const { s, me } = useHolder();
  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;
  const feed = accessFeed(s, me.id);
  const warrantIds = [...new Set(feed.filter((e) => e.warrantId != null).map((e) => e.warrantId!))];
  const warrants = warrantIds.map((id) => s.warrants.find((w) => w.id === id)!).filter(Boolean);
  const other = feed.filter((e) => e.warrantId == null);
  const p = profileFor(s, me.country);
  const disclosed = warrants.filter((w) => w.status === 'disclosed').length;
  const refused = feed.filter((e) => e.kind === 'request_refused' || e.kind === 'contract_rejected').length;

  return (
    <PhoneShell
      side={
        <>
          <div className="card card-p stack-s small">
            <span className="lbl">Where this comes from</span>
            <p className="muted">
              Every warrant, approval, disclosure and refusal is an event on Stellar. Your app reads the ones about your address. The same entries
              are on the <Link to="/log">public log</Link>, without your name.
            </p>
          </div>
          <div className="card card-p stack-s small">
            <span className="lbl">Delayed notices</span>
            <p className="muted">
              In {countryName(me.country)} ({p.name}) a regulator may delay your notice for up to {p.rules.regulator.maxEmbargoDays} days during an
              investigation; a court up to {p.rules.court.maxEmbargoDays} days. Tax offices can't delay it. The public log still shows that a warrant
              exists, with the account hidden. When the delay ends, it appears here.
            </p>
          </div>
        </>
      }
    >
      <h2>Who looked at my money</h2>
      <div className="grid2" style={{ gap: 8 }}>
        <div className="card card-p stat">
          <div className="v">{disclosed}</div>
          <div className="k">disclosures</div>
        </div>
        <div className="card card-p stat">
          <div className="v">{refused}</div>
          <div className="k">attempts refused</div>
        </div>
      </div>
      {warrants.length === 0 && other.length === 0 && (
        <Note tone="ok" title="No one has looked">
          No authority has asked about your account.
        </Note>
      )}
      {warrants.map((w) => (
        <WarrantCard key={w.id} s={s} w={w} entries={feed.filter((e) => e.warrantId === w.id)} />
      ))}
      {other.map((e) => (
        <div key={e.id} className="card card-p stack-s small">
          <div className="between">
            <strong>{e.kind === 'self_export' ? 'You exported a statement' : e.title}</strong>
            {e.kind === 'contract_rejected' ? <Tag tone="ok">Blocked</Tag> : <Tag>Only you see this</Tag>}
          </div>
          <span className="muted">{e.detail}</span>
          <span className="xs faint">
            {dateTime(e.at)} · {e.actor}
          </span>
        </div>
      ))}
    </PhoneShell>
  );
}

function WarrantCard({ s, w, entries }: { s: State; w: Warrant; entries: LogEntry[] }) {
  const [open, setOpen] = useState(false);
  const [match, setMatch] = useState<boolean | null>(null);
  const r = requesterOf(s, w.requesterId);
  const records = recordsFor(s, w.subject, w.from, w.to);
  useEffect(() => {
    if (!w.disclosure) return;
    let live = true;
    statementHash(records).then((h) => live && setMatch(h === w.disclosure!.statementHash));
    return () => {
      live = false;
    };
  }, [w.id, w.disclosure?.statementHash]);

  return (
    <div className="card">
      <div className="card-h">
        <div>
          <div className="strong">{r?.name}</div>
          <div className="xs muted">
            Warrant #{w.id} · {range(w.from, w.to)}
          </div>
        </div>
        <WarrantTag w={w} />
      </div>
      <div className="card-b stack-s small">
        <div>
          <span className="muted">Reason given:</span> {w.basis} · ref {w.reference}
        </div>
        <ul className="timeline" style={{ marginTop: 8 }}>
          {[...entries].reverse().map((e) => (
            <li key={e.id}>
              <span
                className={`dot ${e.kind === 'disclosure' || e.kind === 'warrant_approved' ? 'ok' : e.kind === 'warrant_rejected' || e.kind === 'request_refused' ? 'bad' : 'warn'}`}
              />
              <div className="strong">{plain(e)}</div>
              <div className="xs muted">
                {dateTime(e.at)}
                {e.kind === 'warrant_approved' || e.kind === 'warrant_rejected' ? ` · “${e.detail}”` : ''}
              </div>
            </li>
          ))}
        </ul>
        {w.disclosure && (
          <>
            <button className="btn sec sm" onClick={() => setOpen(!open)} aria-expanded={open}>
              <Icon name="eye" size={15} /> {open ? 'Hide' : 'See exactly what they received'}
            </button>
            {open && (
              <div className="stack-s">
                {records.map((x) => (
                  <div key={x.tx} className="between xs" style={{ borderBottom: '1px solid var(--line-2)', padding: '6px 0' }}>
                    <span>
                      {date(x.at)} · {nameOf(s, x.counterparty)}
                    </span>
                    <span className="num strong">
                      {x.direction === 'in' ? '+' : '−'}
                      {money(x.amount)}
                    </span>
                  </div>
                ))}
                <div className="xs muted">They received dates, counterparty addresses, amounts and notes. Not your name, ID or any other month.</div>
                {match != null && (
                  <Tag tone={match ? 'ok' : 'bad'} icon={match ? 'check' : 'x'}>
                    {match ? 'Matches the hash on the public log' : 'Does not match the public hash'}
                  </Tag>
                )}
              </div>
            )}
          </>
        )}
        <Link to={`/log/warrants/${w.id}`} className="xs">
          Public record of warrant #{w.id}
        </Link>
      </div>
    </div>
  );
}

function plain(e: LogEntry): string {
  switch (e.kind) {
    case 'warrant_filed':
      return `${e.actor} asked for your records`;
    case 'warrant_approved':
      return `${e.actor} approved`;
    case 'warrant_rejected':
      return `${e.actor} rejected`;
    case 'disclosure':
      return e.title.replace(/^Warrant #\d+ disclosed · /, 'Disclosed: ');
    case 'request_refused':
      return 'They asked for dates outside the warrant. Refused, 0 records.';
    default:
      return e.title;
  }
}

