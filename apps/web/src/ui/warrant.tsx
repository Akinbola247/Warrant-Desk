/**
 * A warrant, shown the same way to everyone: the instrument (what was asked
 * for), its lifecycle, the custodians' decision and the public activity.
 */
import type { ReactNode } from 'react';
import type { Council, Warrant } from '../lib/queries';
import { ago, dateTime, short, unixDate, unixDateTime } from '../lib/format';
import { AccountLink, Copy, Icon, type LifeStep, Lifecycle, Note, Quorum, Tag, TxLink, WarrantTag } from './kit';

export const KIND_LABEL: Record<Warrant['kind'], string> = {
  tax_authority: 'Tax authority',
  financial_regulator: 'Financial regulator',
  court: 'Court',
  law_enforcement: 'Law enforcement',
};

export function seatName(council: Council | undefined, seat: number) {
  return council?.seats.find((s) => s.seat === seat)?.custodian?.name ?? `Custodian ${seat}`;
}

export function Votes({ w }: { w: Warrant }) {
  const yes = w.votes.filter((v) => v.approve).length;
  return <Quorum yes={yes} no={w.votes.length - yes} />;
}

/** The account a warrant names, or that it is sealed. */
export function Subject({ w, full }: { w: Warrant; full?: boolean }) {
  const id = w.subject.named ?? w.revealed;
  if (!id) return <Tag tone="dark" icon="lock">Sealed</Tag>;
  return full ? <AccountLink id={id} /> : <span className="mono" title={id}>{short(id, 4, 4)}</span>;
}

export function Period({ w }: { w: Warrant }) {
  return <span className="nowrap">{unixDate(w.from)} – {unixDate(w.to)}</span>;
}

/** Where a warrant stands: filed, custodian review, approval, disclosure. */
export function WarrantLifecycle({ w }: { w: Warrant }) {
  const yes = w.votes.filter((v) => v.approve).length;
  const decidedAt = w.votes.length ? w.votes[w.votes.length - 1].at : undefined;
  const steps: LifeStep[] = [{ label: 'Filed', detail: dateTime(w.filedAt), state: 'done' }];
  switch (w.status) {
    case 'pending':
      steps.push({ label: 'Custodian review', detail: `${yes} of 2 approvals`, state: 'now' }, { label: 'Approved', state: 'todo' }, { label: 'Disclosed', state: 'todo' });
      break;
    case 'approved':
      steps.push({ label: 'Custodian review', detail: '2 of 3 approved', state: 'done' }, { label: 'Approved', detail: w.expiresAt ? `Usable until ${unixDate(w.expiresAt)}` : decidedAt && dateTime(decidedAt), state: 'now' }, { label: 'Disclosed', detail: 'Awaiting collection', state: 'todo' });
      break;
    case 'disclosed':
      steps.push({ label: 'Custodian review', detail: '2 of 3 approved', state: 'done' }, { label: 'Approved', state: 'done' }, { label: 'Disclosed', detail: `${w.eventCount ?? 0} transactions${w.disclosedAt ? ` · ${dateTime(w.disclosedAt)}` : ''}`, state: 'done' });
      break;
    case 'rejected':
      steps.push({ label: 'Rejected', detail: decidedAt ? `By two custodians · ${dateTime(decidedAt)}` : 'By two custodians', state: 'stop' }, { label: 'Nothing disclosed', state: 'skip' });
      break;
    case 'withdrawn':
      steps.push({ label: 'Withdrawn', detail: 'By the authority', state: 'stop' }, { label: 'Nothing disclosed', state: 'skip' });
      break;
    case 'expired':
      steps.push({ label: 'Custodian review', detail: '2 of 3 approved', state: 'done' }, { label: 'Expired unused', detail: w.expiresAt ? unixDate(w.expiresAt) : undefined, state: 'stop' }, { label: 'Nothing disclosed', state: 'skip' });
      break;
  }
  return <Lifecycle steps={steps} />;
}

function Clause({ k, children }: { k: ReactNode; children: ReactNode }) {
  return <li><span className="ck">{k}</span><span className="cv">{children}</span></li>;
}

/**
 * The warrant as a legal instrument: who asks, for which account and
 * period, on what authority. Everything here is on Stellar.
 */
export function Instrument({ w, children }: { w: Warrant; children?: ReactNode }) {
  const days = Math.round((w.to - w.from) / 86400);
  const sealed = Boolean(w.subject.sealed && !w.revealed);
  return (
    <article className="instrument">
      <header className="instrument-h">
        <div className="between">
          <h2>Warrant No. {w.id}</h2>
          <div className="row-s"><WarrantTag status={w.status} />{w.violation && <Tag tone="bad" icon="alert">Outside jurisdiction</Tag>}</div>
        </div>
        <p className="by">Filed by <b style={{ color: 'var(--text)', fontWeight: 600 }}>{w.requesterName ?? 'an accredited authority'}</b>, {KIND_LABEL[w.kind]}, {ago(w.filedAt)}. The clauses below are the on-chain record.</p>
      </header>
      {sealed && (
        <div className="seal-strip">
          <Icon name="lock" size={16} />
          <span>The account is under seal until {unixDate(w.embargoUntil)} at the latest. Its holder is told when the seal ends; anyone can then check it is the account committed to at filing.</span>
        </div>
      )}
      <ol className="clauses">
        <Clause k="Requesting authority">
          {w.requesterName ?? 'Authority'} <span className="muted">· {KIND_LABEL[w.kind]}</span>
          <div className="small"><AccountLink id={w.requester} /></div>
        </Clause>
        <Clause k="Account">{sealed ? <span className="row-s"><Tag tone="dark" icon="lock">Sealed</Tag><span className="small muted">commitment <span className="mono">{short(w.subject.sealed!, 8, 6)}</span></span></span> : <AccountLink id={(w.subject.named ?? w.revealed)!} />}</Clause>
        <Clause k="Period covered"><span className="num">{unixDate(w.from)} – {unixDate(w.to)}</span> <span className="muted">· {days} days</span></Clause>
        <Clause k="Legal instrument">
          <span className="small" style={{ display: 'block', marginBottom: 6 }}>
            The file is <b style={{ fontWeight: 600 }}>not</b> stored on Warrant Desk or shown here. Only its SHA-256 is on-chain. Custodians obtain a copy from the authority (secure channel) and check it matches this hash on their device.
          </span>
          <span className="row-s" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <span className="mono break" style={{ fontSize: 12 }}>sha256:{w.docHash}</span><Copy value={w.docHash} />
          </span>
        </Clause>
        <Clause k="Reference">{w.reference || <span className="faint">—</span>}</Clause>
        {w.expiresAt && <Clause k="Approval valid until">{unixDateTime(w.expiresAt)}</Clause>}
        {w.eventCount !== undefined && <Clause k="Disclosed">{w.eventCount} transactions{w.disclosedAt ? ` · ${dateTime(w.disclosedAt)}` : ''}</Clause>}
      </ol>
      <footer className="instrument-f">
        <span className="small muted row-s">Filed {dateTime(w.filedAt)} · <TxLink tx={w.filedTx} label="filing transaction" />{w.scopeHash && <> · scope <span className="mono">{short(w.scopeHash, 8, 6)}</span></>}</span>
        {children}
      </footer>
    </article>
  );
}

/** @deprecated kept for older imports */
export const WarrantFacts = Instrument;

/** The three seats' decisions, with their public notes. */
export function SeatDecisions({ w, council, mySeat }: { w: Warrant; council?: Council; mySeat?: number }) {
  const yes = w.votes.filter((v) => v.approve).length;
  return (
    <section className="card">
      <div className="card-h">
        <div className="grow"><h3>Custodian decision</h3><p>Two of three must approve. Votes and notes are public.</p></div>
        <Quorum yes={yes} no={w.votes.length - yes} label={false} />
      </div>
      <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
        {[1, 2, 3].map((seat) => {
          const v = w.votes.find((x) => x.seat === seat);
          return (
            <div key={seat} className="seat-row">
              <span className={`seat-n ${v ? (v.approve ? 'y' : 'n') : ''}`}>{v ? <Icon name={v.approve ? 'check' : 'x'} size={13} stroke={2.6} /> : seat}</span>
              <div className="grow stack-xs">
                <span className="row-s"><b style={{ fontWeight: 500 }}>{seatName(council, seat)}</b>{mySeat === seat && <Tag tone="mut">You</Tag>}</span>
                <span className="small muted">
                  {v ? <>{v.approve ? 'Approved' : 'Rejected'} · {ago(v.at)}</> : w.status === 'pending' ? 'Not voted yet' : 'Did not vote'}
                </span>
                {v?.note && <span className="small" style={{ color: 'var(--text-2)' }}>“{v.note}”</span>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type Step = { at: string; tone: 'ok' | 'warn' | 'bad' | 'info' | ''; icon: string; title: string; detail?: string; tx?: string };

export function WarrantTimeline({ w, council }: { w: Warrant; council?: Council }) {
  const steps: Step[] = [{ at: w.filedAt, tone: 'info', icon: 'doc', title: `Filed by ${w.requesterName ?? 'the authority'}`, tx: w.filedTx }];
  for (const v of w.votes) steps.push({ at: v.at, tone: v.approve ? 'ok' : 'bad', icon: v.approve ? 'check' : 'x', title: `${seatName(council, v.seat)} ${v.approve ? 'approved' : 'rejected'}`, detail: v.note || undefined });
  for (const a of w.attestations) steps.push({ at: a.at, tone: 'ok', icon: 'key', title: `${seatName(council, a.seat)} disclosed ${a.eventCount} transactions`, detail: `Scope ${a.scopeHash.slice(0, 16)}…`, tx: a.tx });
  for (const r of w.refusals) steps.push({ at: r.at, tone: 'bad', icon: 'ban', title: `${seatName(council, r.seat)} refused to disclose`, detail: [r.reason, r.note].filter(Boolean).join(' — ') });
  steps.sort((a, b) => a.at.localeCompare(b.at));
  if (w.status === 'pending') steps.push({ at: '', tone: 'warn', icon: 'hourglass', title: 'Waiting for two of three custodians' });
  if (w.status === 'approved') steps.push({ at: '', tone: 'warn', icon: 'hourglass', title: 'Approved: waiting for the authority to collect the disclosure' });
  if (w.status === 'withdrawn') steps.push({ at: '', tone: '', icon: 'back', title: 'Withdrawn by the authority' });
  if (w.status === 'rejected') steps.push({ at: '', tone: 'bad', icon: 'x', title: 'Rejected: nothing can be disclosed' });
  if (w.status === 'expired') steps.push({ at: '', tone: '', icon: 'clock', title: 'Expired without being used' });
  return (
    <section className="card">
      <div className="card-h"><h3>Activity</h3></div>
      <ol className="timeline card-b">
        {steps.map((s, i) => (
          <li key={i}>
            <span className={`tdot ${s.tone}`}><Icon name={s.icon} size={11} stroke={2.6} /></span>
            <div className="stack-xs">
              <b>{s.title}</b>
              {s.detail && <span className="small" style={{ color: 'var(--text-2)' }}>{s.detail}</span>}
              <span className="xs muted">{s.at ? <span title={dateTime(s.at)}>{ago(s.at)}</span> : ''}{s.tx && <> · <TxLink tx={s.tx} /></>}</span>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function SealedNotice({ w }: { w: Warrant }) {
  if (!w.subject.sealed || w.revealed) return null;
  return (
    <Note tone="mut" icon="lock" title="Sealed by the authority">
      The account is hidden behind a commitment until {unixDate(w.embargoUntil)} at the latest. Anyone can check, once it is revealed, that it is the
      account committed to at filing.
    </Note>
  );
}
