import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { type ApplicationStatus, type QueuedApplication, STATUS, authorityKindName, decideApplication, kindName, useApplicationQueue, useReviewedApplication } from '../../lib/applications';
import { countryName } from '../../lib/countries';
import { ago, date } from '../../lib/format';
import { useOrgContext } from '../../lib/useOrg';
import { Papers } from '../../ui/documents';
import { AreaField, Btn, Checks, Empty, ErrorNote, Failed, Head, KV, Loading, Note, Options, Sec, Table, Tag, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { History } from '../me/Application';

const FILTERS: [ApplicationStatus, string][] = [['sent', 'Waiting for us'], ['correction', 'Correction asked'], ['approved', 'Approved'], ['declined', 'Declined'], ['withdrawn', 'Withdrawn']];

/** The Applications tab under Organizations: everything sent, by where it stands. */
export function ApplicationQueue({ operatorId }: { operatorId: string }) {
  const q = useApplicationQueue();
  const [show, setShow] = useState<ApplicationStatus>('sent');
  if (q.isError) return <Failed what="The applications could not be loaded" retry={() => void q.refetch()} />;
  if (!q.data) return <Loading lines={5} />;
  const { applications, counts } = q.data;
  const list = applications.filter((a) => a.status === show);
  const row = (a: QueuedApplication) => ({
    key: a.id,
    cells: [
      <><b>{a.legalName}</b><span className="under">{countryName(a.country)} · {a.papers} {a.papers === 1 ? 'paper' : 'papers'}</span></>,
      <>{kindName(a.kind)}<span className="under">{a.kind === 'authority' ? authorityKindName(a.authorityKind) : a.independent ? 'Says it is independent' : 'Connected to Warrant Desk'}</span></>,
      <>{a.applicant.name ?? a.applicant.email}<span className="under">{a.position}</span></>,
      a.sentAt ? date(a.sentAt) : '',
      <><Tag tone={STATUS[a.status].tone}>{STATUS[a.status].staff}</Tag>{a.status === 'sent' && a.openedBy && <span className="under">Opened by {a.openedBy}, {ago(a.openedAt!)}</span>}{a.status === 'correction' && <span className="under">Waiting for them</span>}</>,
      <Btn sm kind={a.status === 'sent' ? 'pri' : 'sec'} to={`/operator/${operatorId}/applications/${a.id}`}>{a.status === 'sent' ? 'Review' : 'Open'}</Btn>,
    ],
  });
  return (
    <>
      <div className="acts" role="group" aria-label="Show" style={{ marginBottom: 16 }}>
        {FILTERS.map(([k, label]) => (
          <button key={k} type="button" className={`btn sm ${show === k ? 'pri' : 'sec'}`} aria-pressed={show === k} onClick={() => setShow(k)}>{label} · {counts[k] ?? 0}</button>
        ))}
      </div>
      {list.length
        ? <Table cols={['Organization', 'Kind', 'Applicant', 'Sent', 'Where it stands', '']} rows={list.map(row)} />
        : <Empty icon="inbox" title={show === 'sent' ? 'Nothing is waiting' : `None ${STATUS[show].staff.toLowerCase()}`}>Authorities and custodians apply from their own accounts. Businesses set themselves up and appear under All.</Empty>}
      <div className="two" style={{ marginTop: 24 }}>
        <Note title="Businesses set themselves up">They appear under All as soon as they are created. Their details still come to Businesses to check before payroll opens or the monthly limit goes.</Note>
        <Note title="Inviting still works">Add an organization creates it and emails its owner an invitation, as before. Use it when you have already agreed with an organization off the platform.</Note>
      </div>
    </>
  );
}

type Outcome = 'approve' | 'correct' | 'decline';

/** One application, and the decision on it. */
export default function ApplicationReview() {
  const ctx = useOrgContext();
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useReviewedApplication(id);
  const [outcome, setOutcome] = useState<Outcome>('approve');
  const [message, setMessage] = useState('');
  const decide = useAction(async () => {
    await decideApplication(id!, outcome, message);
    await qc.invalidateQueries({ queryKey: ['op-application', id] });
    await qc.invalidateQueries({ queryKey: ['op-applications'] });
    await qc.invalidateQueries({ queryKey: ['op-orgs'] });
    setMessage('');
    toast(outcome === 'approve' ? 'Approved' : outcome === 'correct' ? 'Sent back for a correction' : 'Declined');
  });
  if (ctx?.org.kind !== 'operator') return <NotFound />;
  if (q.isError) return <Failed what="This application could not be loaded" retry={() => void q.refetch()} />;
  if (!q.data) return <Loading big />;
  const a = q.data;
  const back: [string, string] = ['Applications', `/operator/${ctx.org.id}/organizations?tab=applications`];
  const who = a.applicant.name ?? a.applicant.email;
  const id_ = a.applicant.identity;
  const needsNote = outcome !== 'approve';

  return (
    <>
      <Head back={back} title={<>{a.legalName} <Tag tone={STATUS[a.status].tone}>{STATUS[a.status].staff}</Tag></>}
        sub={`Application for ${a.kind === 'authority' ? `an authority: ${authorityKindName(a.authorityKind).toLowerCase()}` : 'a custodian'}, ${countryName(a.country)}.${a.sentAt ? ` Sent ${date(a.sentAt)}.` : ''}`} />
      <div className="split">
        <div>
          <Sec title="The organization">
            <KV rows={[
              ['Legal name', a.legalName],
              ['Kind', a.kind === 'authority' ? authorityKindName(a.authorityKind) : 'Custodian'],
              ['Country', countryName(a.country)],
              a.registrationNumber ? ['Registration number', a.registrationNumber] : null,
              ['Official website', a.website ? <a className="lnk" href={a.website} target="_blank" rel="noopener noreferrer">{a.website}</a> : 'None given'],
              a.kind === 'custodian' ? ['Independent of Warrant Desk', a.independent ? <>Yes, it says.<span className="under">{a.independenceNote}</span></> : 'No, connected'] : null,
            ]} />
            {a.kind === 'authority' && a.sameCountryAuthorities !== null && (
              <p className="fine">Authorities already on Warrant Desk for {countryName(a.country)}: {a.sameCountryAuthorities || 'none'}.</p>
            )}
          </Sec>
          <Sec title="The applicant">
            <p><b>{who}</b>, {a.position}<span className="under">{a.applicant.email}{a.workEmail && a.workEmail !== a.applicant.email ? ` · work: ${a.workEmail}` : ''}</span></p>
            <Checks items={[
              id_.status === 'approved'
                ? ['ok', 'Identity verified', `${id_.by === 'desk' ? 'By the compliance desk' : 'Through Self'}${id_.at ? ` on ${date(id_.at)}` : ''}${id_.country ? `, country ${countryName(id_.country)}` : ''}`]
                : ['warn', 'Identity not verified', 'Their verification has lapsed or changed since they applied.'],
              a.workEmail
                ? (a.applicant.emailMatchesSite ? ['ok', "Work email is at the website's domain"] : ['warn', "Work email is not at the website's domain", a.website ? 'Check that they work there.' : 'No website was given to compare.'])
                : ['todo', 'No work email given'],
              ['todo', `Signed up ${date(a.applicant.signedUpAt)}`, a.applicant.organizations.length ? `Also in: ${a.applicant.organizations.map((o) => `${o.name} (${o.role})`).join(', ')}` : 'In no other organization'],
            ]} />
          </Sec>
          <Sec title="Papers" sub="They open in your browser only.">
            {a.orgId ? <Papers kind={a.kind} orgId={a.orgId} empty={<p className="fine">No papers.</p>} /> : <p className="fine">Deleted with the application.</p>}
          </Sec>
          <Sec title="History"><History events={a.events} /></Sec>
        </div>

        <div>
          {a.mine ? (
            <Note tone="info" title="This is your own application">Another member of staff decides it.</Note>
          ) : a.status === 'sent' ? (
            <section className="decide">
              <h2>Your decision</h2>
              <Options label="Decision" value={outcome} onChange={setOutcome} options={[
                ['approve', 'Approve', `Adds it, with ${who} as owner`],
                ['correct', 'Ask for a correction', 'They change it and send it again'],
                ['decline', 'Decline', 'Deletes it and its papers, with your reason'],
              ]} />
              <AreaField label={needsNote ? (outcome === 'correct' ? 'What needs correcting' : 'Reason, for the applicant') : 'Message to the applicant'} optional={!needsNote} value={message} max={2000} onChange={setMessage} />
              {outcome === 'approve' && (
                <Checks items={[
                  ['todo', `Creates ${a.legalName}`],
                  ['todo', `Makes ${who} its owner and emails them`],
                  a.kind === 'authority'
                    ? ['todo', 'Once they create its account, propose it to the custodians', 'From All organizations, with these papers already attached.']
                    : ['todo', 'Once they create its account and switch on its node, give it a seat', 'Under Council and rules. You set whether the seat is independent.'],
                ]} />
              )}
              <ErrorNote error={decide.error} />
              <Btn kind={outcome === 'decline' ? 'dng' : 'pri'} wide busy={decide.busy} disabled={needsNote && !message.trim()} onClick={() => decide.run()}>
                {outcome === 'approve' ? 'Approve' : outcome === 'correct' ? 'Send it back' : 'Decline'}
              </Btn>
              <p className="fine" style={{ marginTop: 10 }}>Recorded in Staff activity. Nothing goes on Stellar yet.</p>
            </section>
          ) : a.status === 'correction' ? (
            <Note tone="warn" title="Waiting for the applicant to correct it">“{a.message}”</Note>
          ) : a.status === 'approved' ? (
            <Note tone="ok" title="Approved" action={<Btn sm to={`/operator/${ctx.org.id}/organizations`}>See organizations</Btn>}>
              {a.legalName} is in {who}'s account{a.decidedAt ? ` since ${date(a.decidedAt)}` : ''}. {a.kind === 'authority' ? 'Once its account exists, propose it to the custodians.' : 'Once its node is switched on, give it a seat.'}
            </Note>
          ) : (
            <Note tone={a.status === 'declined' ? 'bad' : 'mut'} title={STATUS[a.status].staff}>{a.message ? `“${a.message}”` : 'Its papers were deleted.'}</Note>
          )}
        </div>
      </div>
    </>
  );
}
