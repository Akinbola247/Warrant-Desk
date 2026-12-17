import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { dateTime, periodOf, unixDate } from '../../lib/format';
import { type Warrant, useMyWarrants, useNotices } from '../../lib/queries';
import { aboutMyRecords } from '../../lib/workspace';
import { Await, Btn, Checks, Dialog, Empty, Head, KV, Note, Row, Rows, Sec, Tag, WarrantTag, toast, useAction } from '../../ui/kit';
import { KIND_LABEL, WarrantTrack } from '../../ui/warrant';

function next(w: Warrant): string {
  const no = w.votes.filter((v) => !v.approve).length;
  const yes = w.votes.length - no;
  switch (w.status) {
    case 'pending': return `${yes ? 'One more approval' : 'Two approvals'} would let them read that period. ${no ? 'One more refusal' : 'Two refusals'} would end it. We will email you either way.`;
    case 'approved': return `It is approved. The authority can open your payments for these dates${w.expiresAt ? ` until ${unixDate(w.expiresAt)}` : ''}.`;
    case 'disclosed': return 'Nothing more. The authority has read the payments in that period, and nothing outside it.';
    case 'rejected': return 'Nothing. The custodians refused, so nothing was opened.';
    case 'withdrawn': return 'Nothing. The authority withdrew it, so nothing was opened.';
    default: return 'Nothing. The approval ran out before anything was opened.';
  }
}

function Request({ w, onObject }: { w: Warrant; onObject: () => void }) {
  const p = periodOf(w);
  return (
    <article className="req">
      <div className="sec-h"><div><h2>{w.requesterName ?? 'An authority'}</h2><p>{KIND_LABEL[w.kind]}. Warrant #{w.id}, filed {dateTime(w.filedAt)}</p></div><WarrantTag status={w.status} /></div>
      <WarrantTrack w={w} />
      <KV rows={[['What they asked for', `Your payments from ${p.from} to ${p.to}`], ['Their reference', w.reference], ['What happens next', next(w)]]} />
      <div className="acts"><Btn to={`/public/warrants/${w.id}`}>See the full warrant</Btn>{(w.status === 'pending' || w.status === 'approved') && <Btn onClick={onObject}>How to object</Btn>}</div>
    </article>
  );
}

export default function Access() {
  const warrants = useMyWarrants();
  const notices = useNotices();
  const qc = useQueryClient();
  const [help, setHelp] = useState<'how' | Warrant | null>(null);
  const read = useAction(async (ids: string[]) => {
    await Promise.all(ids.map((id) => api(`/me/notifications/${id}/read`, {})));
    await qc.invalidateQueries({ queryKey: ['notices'] });
  });
  const markRead = async (ids: string[]) => {
    await read.run(ids);
  };
  const close = () => setHelp(null);

  return (
    <>
      <Head title="Record requests" sub="Authorities that have asked to see your payments, and what was decided." />
      <Await q={warrants} what="Your requests could not be loaded" lines={6}>
        {({ warrants: list }) => {
          const live = list.filter((w) => w.status === 'pending' || w.status === 'approved');
          const past = list.filter((w) => !live.includes(w));
          const late = live.some((w) => w.subject.sealed && w.revealed);
          if (!list.length) {
            return <Empty icon="checkc" title="Nobody has asked to see your records" action={<Btn onClick={() => setHelp('how')}>How requests work</Btn>}>If an authority files a warrant about your account, it appears here and we email you. Some authorities are allowed to delay that notice.</Empty>;
          }
          return (
            <>
              {late && <Note tone="info" title="You are being told about one of these late">The authority was allowed to delay your notice. The delay has ended, so we can tell you now.</Note>}
              {live.map((w) => <Request key={w.id} w={w} onObject={() => setHelp(w)} />)}
              {!live.length && <Note tone="ok" title="No request is open right now">Earlier requests are listed below.</Note>}
              {past.length > 0 && (
                <Sec title="Earlier requests">
                  <Rows>{past.map((w) => { const p = periodOf(w); return <Row key={w.id} icon="doc" title={`${w.requesterName ?? 'An authority'}, warrant #${w.id}`} to={`/public/warrants/${w.id}`} right={<WarrantTag status={w.status} />}>Asked for {p.from} to {p.to}. {next(w).replace(/^Nothing( more)?\. /, '')}</Row>; })}</Rows>
                </Sec>
              )}
            </>
          );
        }}
      </Await>
      <Await q={notices} what="Your messages could not be loaded" lines={3}>
        {({ notifications }) => {
          const about = notifications.filter(aboutMyRecords);
          const unread = about.filter((n) => !n.read_at).map((n) => n.id);
          return about.length ? (
            <Sec title="Messages about your records" sub="Also sent to you by email." right={unread.length > 1 && <Btn sm busy={read.busy} onClick={() => { void markRead(unread).then(() => toast('All marked as read')); }}>Mark all as read</Btn>}>
              <Rows>
                {about.map((n) => (
                  <Row key={n.id} icon="bell" tone={n.read_at ? undefined : 'warn'} title={n.title} right={n.read_at ? <Tag>Read</Tag> : <Btn sm disabled={read.busy} onClick={() => void markRead([n.id])}>Mark as read</Btn>}>
                    <span className="pre">{n.body}</span><span className="fine-i">{dateTime(n.created_at)}</span>
                  </Row>
                ))}
              </Rows>
            </Sec>
          ) : null;
        }}
      </Await>
      {help === 'how' && (
        <Dialog title="How a request works" onClose={close} footer={<Btn onClick={close}>Close</Btn>}>
          <Checks items={[
            ['ok', 'An approved authority files a warrant', 'For one account and a fixed period.'],
            ['ok', 'Two of three custodians must approve', 'Each checks the legal document separately.'],
            ['ok', 'Only that period is opened', 'To the officer who filed. Usually you are told when it is filed. Some authorities may delay that for a limited time.'],
          ]} />
        </Dialog>
      )}
      {help && help !== 'how' && (
        <Dialog title="How to object" onClose={close} footer={<Btn onClick={close}>Close</Btn>}>
          <p>Warrant Desk cannot cancel a warrant. These are the people who can act on an objection:</p>
          <Checks items={[
            ['ok', 'The authority that filed', `Quote its reference, ${help.reference}. It can withdraw the warrant at any time before a decision.`],
            ['ok', 'A court or ombudsman in your country', 'A lawyer can tell you whether the document behind the warrant can be challenged.'],
            ['ok', 'The public record', 'The warrant, each vote and each note are public and can be used as evidence.'],
          ]} />
        </Dialog>
      )}
    </>
  );
}
