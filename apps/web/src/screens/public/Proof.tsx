import { Link, useParams } from 'react-router-dom';
import { accountOf, custodianOf, isEmbargoed, profileFor, requesterOf, sortedLog, useStore, warrantOf } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, dateTime, daysBetween, range, short } from '../../lib/format';
import { Hash, Icon, KV, Note, PageHead, Tag, TxLink, WarrantTag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

export default function PublicProof() {
  const { id } = useParams();
  const s = useStore();
  const w = warrantOf(s, Number(id));
  if (!w)
    return (
      <RoleShell role="public">
        <PageHead title="Warrant not found" actions={<Link className="btn sec" to="/log">Back to log</Link>} />
      </RoleShell>
    );
  const r = requesterOf(s, w.requesterId)!;
  const subj = accountOf(s, w.subject);
  const hidden = isEmbargoed(w);
  const rule = subj ? profileFor(s, subj.country).rules[r.kind] : undefined;
  const days = daysBetween(w.from, w.to);
  const events = sortedLog(s.log.filter((e) => e.visibility === 'public' && e.warrantId === w.id)).reverse();

  return (
    <RoleShell role="public">
      <PageHead
        crumb={
          <Link to="/log" className="crumb">
            <Icon name="back" size={14} /> Transparency log
          </Link>
        }
        title={`Warrant #${w.id} · public record`}
        sub="Everything below comes from Stellar. Anyone can check it without trusting Harbor."
        actions={<WarrantTag w={w} />}
      />
      <div className="split">
        <div className="stack-l">
          <section className="card card-p stack">
            <KV
              rows={[
                ['Filed by', <span>{r.name} <Tag tone="ok">Accredited {r.accreditedAt ? date(r.accreditedAt) : ''}</Tag></span>],
                ['Account', hidden ? <Tag icon="lock">Hidden until {date(w.embargoUntil!)} (embargo)</Tag> : <span className="mono">{short(w.subject, 6, 6)}</span>],
                ['Resident in', countryName(subj?.country ?? 'ZZ')],
                ['Date range', <span>{range(w.from, w.to)} · {days} days{rule?.maxWindowDays ? ` (limit ${rule.maxWindowDays})` : ''}</span>],
                ['Reason', `${w.basis} · ref ${w.reference}`],
                ['Filed', <span>{dateTime(w.filedAt)} · <TxLink tx={w.filedTx} /></span>],
                ['Access ends', w.expiresAt ? date(w.expiresAt) : '—'],
              ]}
            />
            <Hash label="Legal-basis document SHA-256" value={w.docHash || 'No document attached'} />
            {w.disclosure && <Hash label={`Statement SHA-256 · ${w.disclosure.records} records · ${dateTime(w.disclosure.at)}`} value={w.disclosure.statementHash} />}
          </section>

          <section className="card">
            <div className="card-h">
              <h3>Timeline</h3>
            </div>
            <ul className="timeline card-b">
              {events.map((e) => (
                <li key={e.id}>
                  <span className={`dot ${e.kind === 'warrant_approved' || e.kind === 'disclosure' ? 'ok' : e.kind === 'warrant_filed' ? 'warn' : 'bad'}`} />
                  <div className="strong small">{e.title}</div>
                  <div className="xs muted">
                    {dateTime(e.at)} · {e.actor} · {e.detail} · <TxLink tx={e.tx} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <aside className="stack">
          <div className="card card-p stack-s">
            <span className="lbl">Custodian votes</span>
            {[...w.approvals.map((a) => ({ ...a, v: 'yes' })), ...w.rejections.map((a) => ({ ...a, v: 'no' }))].map((a) => {
              const c = custodianOf(s, a.custodianId);
              return (
                <div key={a.custodianId} className="list-item small">
                  <span>
                    <strong>{c?.name}</strong> {c && !c.independent && <span className="muted">(operator)</span>}
                    <br />
                    <span className="xs muted">“{a.note}”</span>
                  </span>
                  <Tag tone={a.v === 'yes' ? 'ok' : 'bad'}>{a.v === 'yes' ? 'Approved' : 'Rejected'}</Tag>
                </div>
              );
            })}
            {w.approvals.length + w.rejections.length === 0 && <span className="muted small">No votes yet.</span>}
          </div>
          <div className="card card-p stack-s small">
            <span className="lbl">What this proves</span>
            <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li>Who asked, under which rule, for which dates</li>
              <li>Which custodians agreed, in their own name</li>
              <li>That the range was within {subj ? countryName(subj.country) : 'the country'}'s limit</li>
              <li>Exactly which statement was released (its hash)</li>
            </ul>
          </div>
          {w.disclosure && (
            <Link to={`/log/verify?w=${w.id}`} className="btn pri">
              Verify a copy of this statement
            </Link>
          )}
          {hidden && (
            <Note tone="info" title="Why the account is hidden">
              A regulator asked to delay the holder's notice during an investigation. That's allowed for at most {rule?.maxEmbargoDays} days here.
              The warrant itself is still public.
            </Note>
          )}
        </aside>
      </div>
    </RoleShell>
  );
}
