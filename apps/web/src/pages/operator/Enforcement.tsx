import { useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName } from '../../lib/countries';
import { type BlockRequest, decideBlockRequest, publicReason, useAllBlockRequests } from '../../lib/blocks';
import { date, dateTime } from '../../lib/format';
import { useDenyList, useRequesters } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { AccountLink, AreaField, Await, Btn, Checks, Dialog, Empty, ErrorNote, Head, Lnk, Note, Table, Tabs, Tag, TextField, TxLink, onSubmit, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL } from '../../ui/warrant';
import type { OnChain } from './api';

type Ask = { op: 'block' } | { op: 'unblock'; account: string } | { op: 'suspend'; account: string; name: string } | { op: 'grant'; r: BlockRequest } | { op: 'decline'; r: BlockRequest };

export default function Enforcement() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const deny = useDenyList();
  const requesters = useRequesters();
  const blockRequests = useAllBlockRequests(ctx?.org.kind === 'operator');
  const [tab, setTab] = useTab(['deny', 'requests', 'authorities'] as const, 'deny');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [account, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [last, setLast] = useState<{ title: string; tx: string } | null>(null);
  const who = account.trim();
  const valid = StrKey.isValidContract(who) || StrKey.isValidEd25519PublicKey(who);
  const already = deny.data?.accounts.some((d) => d.account === who);
  const reasonOk = reason.trim().length >= 3;

  const act = useAction(async () => {
    const why = reason.trim();
    if (ask!.op === 'grant' || ask!.op === 'decline') {
      const r = ask!.r;
      const d = await decideBlockRequest(r.id, ask!.op === 'grant' ? { decision: 'block', reason: why } : { decision: 'decline', answer: why });
      await Promise.all(['block-requests', 'deny'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      if (d.outcome === 'blocked' && d.tx) setLast({ title: d.already ? 'The account was already blocked. The request is answered' : 'The account is blocked', tx: d.tx });
      else toast(`${r.authority} was told you declined`);
    } else if (ask!.op === 'suspend') {
      const r = await api<OnChain>('/operator/requesters/suspend', { account: ask!.account, reason: why });
      await qc.invalidateQueries({ queryKey: ['requesters'] });
      setLast({ title: `${ask!.name} is suspended`, tx: r.tx });
    } else {
      const remove = ask!.op === 'unblock';
      const r = await api<OnChain>('/operator/deny-list', { account: ask!.op === 'unblock' ? ask!.account : who, reason: why, remove });
      await qc.invalidateQueries({ queryKey: ['deny'] });
      setLast({ title: remove ? 'The account can be used again' : 'The account is blocked', tx: r.tx });
    }
    setAsk(null);
  });
  const open = (a: Ask) => { setAccount(''); setReason(a.op === 'grant' ? publicReason(a.r) : ''); setTried(false); act.setError(null); setAsk(a); };
  const submit = onSubmit(() => {
    setTried(true);
    if (ask!.op === 'grant' && reason.trim().length > 200) return;
    if (reasonOk && (ask!.op !== 'block' || (valid && !already))) void act.run();
  });
  const close = () => setAsk(null);
  const waiting = (blockRequests.data ?? []).filter((r) => !r.outcome).length;
  if (ctx?.org.kind !== 'operator') return <NotFound />;
  const reasonField = <AreaField label="Public reason" max={200} value={reason} onChange={setReason} help="Between 3 and 200 characters. Say what it rests on, and leave out personal details." error={tried && !reasonOk ? 'Write a reason that can be published.' : undefined} />;
  const foot = (label: string, kind: 'pri' | 'dng') => <><Btn onClick={close} disabled={act.busy}>Cancel</Btn><Btn kind={kind} submit="restrict" busy={act.busy}>{label}</Btn></>;

  return (
    <>
      <Head title="Restrictions" sub="Block an account, or stop an authority from filing. Everything here is public." />
      {last && <Note tone="ok" title={last.title}>The reason is on the public record. <TxLink tx={last.tx} /></Note>}
      {tab !== 'requests' && waiting > 0 && <Note tone="warn" title={`${waiting === 1 ? 'An authority asks' : `${waiting} requests ask`} you to block an account`} action={<Btn sm onClick={() => setTab('requests')}>Read {waiting === 1 ? 'it' : 'them'}</Btn>}>Decide soon: money may be moving.</Note>}
      <Tabs value={tab} onChange={setTab} tabs={[['deny', 'Blocked accounts', deny.data?.accounts.length], ['requests', 'Requests', waiting || undefined], ['authorities', 'Authorities', requesters.data?.requesters.length]]} />
      {tab === 'requests' ? (
        <Await q={blockRequests} what="The requests could not be loaded">
          {(list) => (list.length ? (
            <ul className="blockreqs">
              {list.map((r) => (
                <li key={r.id}>
                  <div className="br-h">
                    <div><b>{r.authority}</b> asks to block <AccountLink id={r.account} /></div>
                    <Tag tone={!r.outcome ? 'warn' : r.outcome === 'blocked' ? 'ok' : 'mut'}>{!r.outcome ? 'Waiting for you' : r.outcome === 'blocked' ? 'Blocked' : r.outcome === 'declined' ? 'Declined' : 'Withdrawn'}</Tag>
                  </div>
                  <p className="under">Warrant <Lnk to={`/public/warrants/${r.warrantId}`}>#{r.warrantId}</Lnk> · asked {dateTime(r.requestedAt)}{r.requestedBy ? ` by ${r.requestedBy}` : ''}</p>
                  <p><span className="under">Reason they propose</span>{r.reason}</p>
                  {r.note && <p><span className="under">Their note to you (not published)</span>{r.note}</p>}
                  {r.outcome === 'declined' && <p><span className="under">Your answer{r.decidedBy ? `, by ${r.decidedBy}` : ''}</span>{r.answer}</p>}
                  {r.outcome === 'blocked' && r.tx && <p className="under">Blocked {date(r.decidedAt!)}{r.decidedBy ? ` by ${r.decidedBy}` : ''}. <TxLink tx={r.tx} /></p>}
                  {!r.outcome && <div className="acts"><Btn kind="dng" sm icon="ban" onClick={() => open({ op: 'grant', r })}>Block the account</Btn><Btn sm onClick={() => open({ op: 'decline', r })}>Decline</Btn></div>}
                </li>
              ))}
            </ul>
          ) : <Empty icon="checkc" title="No requests">When an authority asks you to block the account in one of its warrants, it appears here and you are emailed.</Empty>)}
        </Await>
      ) : tab === 'deny' ? (
        <>
          <div className="acts" data-tour="block"><Btn icon="ban" first="block" onClick={() => open({ op: 'block' })}>Block an account</Btn></div>
          <Await q={deny} what="The blocked accounts could not be loaded">
            {({ accounts }) => (accounts.length ? (
              <Table cols={['Account', 'Public reason', 'Since', 'Change']} rows={accounts.map((d) => ({ key: d.account, cells: [<AccountLink id={d.account} />, d.reason, <>{date(d.at)}. <TxLink tx={d.tx} /></>, <Btn sm onClick={() => open({ op: 'unblock', account: d.account })}>Unblock</Btn>] }))} />
            ) : <Empty icon="checkc" title="No account is blocked">Block an account only with a reason you can publish.</Empty>)}
          </Await>
        </>
      ) : (
        <Await q={requesters} what="The authorities could not be loaded">
          {({ requesters: list }) => (list.length ? (
            <Table
              cols={['Authority', 'Kind', 'Country', 'Status', 'Change']}
              rows={list.map((r) => ({ key: r.account, cells: [<><b>{r.name}</b><span className="under">Approved {date(r.accreditedAt)}</span></>, KIND_LABEL[r.kind], countryName(r.country), <><Tag tone={r.status === 'active' ? 'ok' : 'bad'}>{r.status === 'active' ? 'Approved' : 'Suspended'}</Tag>{r.suspension && <span className="under">{r.suspension}</span>}</>, r.status === 'active' ? <Btn sm first="block" onClick={() => open({ op: 'suspend', account: r.account, name: r.name })}>Suspend</Btn> : 'Needs a new vote to return'] }))}
            />
          ) : <Empty icon="org" title="No authority is approved yet">Propose one from Organizations.</Empty>)}
        </Await>
      )}

      {ask?.op === 'block' && (
        <Dialog title="Block an account" onClose={close} busy={act.busy} footer={foot('Block this account', 'dng')}>
          <form id="restrict" onSubmit={submit}>
            <TextField label="Account address" mono placeholder="C… or G…" value={account} onChange={setAccount} error={tried && !valid ? 'Enter the complete address: 56 characters, starting with C or G.' : already ? 'This account is already blocked.' : undefined} />
            {reasonField}
            <Checks items={[['warn', 'They can’t send, receive or withdraw', 'From the moment you confirm.'], ['ok', 'They see the reason when they sign in', 'So does everyone else, on the public record.'], ['ok', 'You can unblock the account later', 'That also needs a public reason.']]} />
            <ErrorNote error={act.error} />
          </form>
        </Dialog>
      )}
      {ask?.op === 'grant' && (
        <Dialog title={`Block the account ${ask.r.authority} asks about?`} onClose={close} busy={act.busy} footer={foot('Block this account', 'dng')}>
          <form id="restrict" onSubmit={submit}>
            <p><AccountLink id={ask.r.account} /> · warrant #{ask.r.warrantId}</p>
            {reasonField}
            <Checks items={[['warn', 'They can’t send, receive or withdraw', 'From the moment you confirm.'], ['ok', 'The holder and the authority are emailed', 'The holder sees the public reason. The authority learns it is done.'], ['ok', 'You can unblock the account later', 'That also needs a public reason.']]} />
            <ErrorNote error={act.error} />
          </form>
        </Dialog>
      )}
      {ask?.op === 'decline' && (
        <Dialog title={`Decline ${ask.r.authority}’s request?`} onClose={close} busy={act.busy} footer={foot('Decline', 'pri')}>
          <form id="restrict" onSubmit={submit}>
            <p>The account stays usable. Tell the authority why, and what would change your answer.</p>
            <AreaField label="Your answer to the authority" max={1000} rows={4} value={reason} onChange={setReason} help="Only the authority reads this. It is not published." error={tried && !reasonOk ? 'Write an answer of at least 3 characters.' : undefined} />
            <ErrorNote error={act.error} />
          </form>
        </Dialog>
      )}
      {ask?.op === 'unblock' && (
        <Dialog title="Unblock this account?" onClose={close} busy={act.busy} footer={foot('Unblock', 'pri')}>
          <form id="restrict" onSubmit={submit}><p><AccountLink id={ask.account} /></p>{reasonField}<p>The holder can use the account again at once.</p><ErrorNote error={act.error} /></form>
        </Dialog>
      )}
      {ask?.op === 'suspend' && (
        <Dialog title={`Suspend ${ask.name}?`} onClose={close} busy={act.busy} footer={foot('Suspend', 'dng')}>
          <form id="restrict" onSubmit={submit}>
            {reasonField}
            <Checks items={[['warn', 'They can’t file warrants or open records', 'This includes warrants already approved.'], ['warn', 'You cannot lift a suspension yourself', 'Custodians must vote to approve them again.']]} />
            <ErrorNote error={act.error} />
          </form>
        </Dialog>
      )}
    </>
  );
}
