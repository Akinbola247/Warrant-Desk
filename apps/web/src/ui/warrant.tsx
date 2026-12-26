/**
 * A warrant, shown the same way to everyone: what was asked for, where it
 * stands, who decided what and why, and the proof of each step.
 */
import type { ReactNode } from 'react';
import type { Council, Warrant } from '../lib/queries';
import { dateTime, date, periodOf, plural, short, unixDate, unixDateTime } from '../lib/format';
import { shownOrgName } from '../lib/names';
import { AccountLink, Addr, Icon, KV, Row, Seats, Table, Term, Track, type TrackStep, TxLink, WarrantTag } from './kit';

const authorityName = (name: string | undefined, fallback: string) => (name ? shownOrgName(name) : fallback);

export const KIND_LABEL: Record<Warrant['kind'], string> = {
  tax_authority: 'Tax authority',
  financial_regulator: 'Financial regulator',
  court: 'Court',
  law_enforcement: 'Law enforcement',
};

export const seatName = (council: Council | undefined, seat: number) => {
  const name = council?.seats.find((s) => s.seat === seat)?.custodian?.name;
  return name ? shownOrgName(name) : `Custodian ${seat}`;
};

/** The named account, or undefined while it is hidden. */
export const accountOf = (w: Pick<Warrant, 'subject' | 'revealed'>) => w.subject.named ?? w.revealed;

/** The account a warrant is about, or when its holder is due to be told. */
export function Who({ w }: { w: Warrant }) {
  const id = accountOf(w);
  return id ? <Addr id={id} /> : <span className="hid"><Icon name="lock" size={14} />Hidden. Notice due {unixDate(w.embargoUntil)}</span>;
}

export function WarrantRow({ w, to }: { w: Warrant; to: string }) {
  const p = periodOf(w);
  return (
    <Row icon="doc" to={to} title={<>#{w.id} {authorityName(w.requesterName, 'An authority')}</>} right={<><Seats votes={w.votes} /><WarrantTag status={w.status} /></>}>
      {KIND_LABEL[w.kind]}. Asks for {p.from} to {p.to} ({plural(p.days, 'day')}). Account <Who w={w} />{w.reference && <>. Reference {w.reference}</>}
    </Row>
  );
}

/** Filed, decided, opened. */
export function WarrantTrack({ w }: { w: Warrant }) {
  const yes = w.votes.filter((v) => v.approve).length;
  const decide: TrackStep = w.status === 'pending'
    ? { title: 'Custodians decide', detail: `${yes} of 2 approvals so far`, state: 'now' }
    : w.status === 'rejected' ? { title: 'Custodians decide', detail: 'Refused', state: 'bad' }
      : w.status === 'withdrawn' ? { title: 'Custodians decide', detail: 'Withdrawn first', state: 'bad' }
        : { title: 'Custodians decide', detail: 'Approved', state: 'done' };
  const open: TrackStep = w.status === 'approved'
    ? { title: 'Records opened', detail: w.expiresAt ? `Can be opened until ${unixDate(w.expiresAt)}` : 'Can be opened now', state: 'now' }
    : w.status === 'disclosed' ? { title: 'Records opened', detail: w.disclosedAt ? date(w.disclosedAt) : undefined, state: 'done' }
      : w.status === 'expired' ? { title: 'Records opened', detail: 'Not opened in time', state: 'bad' }
        : { title: 'Records opened', detail: w.status === 'pending' ? 'Only if two approve' : 'Nothing was opened', state: 'todo' };
  return <Track steps={[{ title: 'Filed', detail: date(w.filedAt), state: 'done' }, decide, open]} />;
}

export interface PaperProps {
  number?: number;
  filed?: string;
  authority: string;
  kind?: string;
  account: ReactNode;
  from?: string;
  to?: string;
  days?: number;
  reference?: string;
  told: string;
  docHash?: string;
}

/** The warrant as a document anyone can read. */
export function Paper(p: PaperProps) {
  return (
    <article className="paper" aria-label={p.number ? `Warrant ${p.number}` : 'Draft warrant'}>
      <header><span>{p.number ? `Warrant #${p.number}` : 'Draft warrant'}</span><span>{p.filed ?? 'Not filed'}</span></header>
      <h2>{p.authority}</h2>
      {p.kind && <p className="kind">{p.kind}</p>}
      <p>asks to read the payment records of</p>
      <p className="who">{p.account}</p>
      <p>from <b>{p.from || '…'}</b> to <b>{p.to || '…'}</b>{p.days ? `, ${plural(p.days, 'day')}` : ''}, and for no other time.</p>
      <dl>
        <div><dt>Reference</dt><dd>{p.reference || '…'}</dd></div>
        <div><dt>Holder is told</dt><dd>{p.told}</dd></div>
        <div><dt><Term k="print">Document fingerprint</Term></dt><dd>{p.docHash ? <code>{p.docHash}</code> : '…'}</dd></div>
      </dl>
    </article>
  );
}

export function WarrantPaper({ w }: { w: Warrant }) {
  const p = periodOf(w);
  const id = accountOf(w);
  return (
    <Paper
      number={w.id} filed={date(w.filedAt)} authority={authorityName(w.requesterName, 'An approved authority')} kind={KIND_LABEL[w.kind]} {...p} reference={w.reference} docHash={w.docHash}
      account={id ? <code>{id}</code> : <span className="hid"><Icon name="lock" size={15} />an account that is hidden for now</span>}
      told={!w.subject.sealed ? 'When filed' : w.revealed ? 'Told after a delay' : `Due ${unixDate(w.embargoUntil)}`}
    />
  );
}

/** What each custodian decided, with its public note. */
export function Decisions({ w, council, mine }: { w: Warrant; council?: Council; mine?: number }) {
  return (
    <ul className="dec">
      {[1, 2, 3].map((seat) => {
        const v = w.votes.find((x) => x.seat === seat);
        return (
          <li key={seat}>
            <span className="q3"><i className={v ? (v.approve ? 'y' : 'n') : ''} /></span>
            <div>
              <b>{seatName(council, seat)}{mine === seat && ' (you)'}</b>
              <span>{v ? `${v.approve ? 'Approved' : 'Refused'}, ${dateTime(v.at)}` : w.status === 'pending' ? 'Has not decided yet' : 'Did not vote'}</span>
              {v?.note && <q>{v.note}</q>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Every recorded step with its public proof, and the technical references. */
export function OnRecord({ w, council }: { w: Warrant; council?: Council }) {
  const steps: { at: string; what: string; tx?: string }[] = [
    { at: w.filedAt, what: `Filed by ${authorityName(w.requesterName, 'the authority')}`, tx: w.filedTx },
    ...w.votes.map((v) => ({ at: v.at, what: `${seatName(council, v.seat)} ${v.approve ? 'approved' : 'refused'}` })),
    ...w.attestations.map((x) => ({ at: x.at, what: `${seatName(council, x.seat)} supplied its part for ${plural(x.eventCount, 'payment')}`, tx: x.tx })),
    ...w.refusals.map((r) => ({ at: r.at, what: `${seatName(council, r.seat)}’s node refused to open the records. ${[r.reason, r.note].filter(Boolean).join('. ')}` })),
    ...(w.disclosedAt ? [{ at: w.disclosedAt, what: 'Records opened by the authority' }] : []),
  ].sort((x, y) => x.at.localeCompare(y.at));
  return (
    <details className="more">
      <summary>Everything on record, with proof</summary>
      <Table cols={['When', 'What happened', 'Proof']} rows={steps.map((x, i) => ({ key: i, cells: [dateTime(x.at), x.what, <TxLink tx={x.tx} />] }))} />
      <KV rows={[
        ['Authority’s account', <AccountLink id={w.requester} />],
        accountOf(w) ? ['Account asked about', <AccountLink id={accountOf(w)!} />] : ['Hidden account, proof code', <code>{w.subject.sealed}</code>],
        w.expiresAt ? ['Approval lasts until', unixDateTime(w.expiresAt)] : null,
        w.eventCount !== undefined ? ['Payments in the period', w.eventCount] : null,
        w.scopeHash ? ['Fingerprint of the records opened', <code title={w.scopeHash}>{short(w.scopeHash, 12, 8)}</code>] : null,
      ]} />
      {w.subject.sealed && <p>Once the account is shown, anyone can check with the proof code that it is the one the authority named when it filed.</p>}
    </details>
  );
}
