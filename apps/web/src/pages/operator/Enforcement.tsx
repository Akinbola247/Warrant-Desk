import { useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName } from '../../lib/countries';
import { date } from '../../lib/format';
import { useDenyList, useRequesters } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { AccountLink, AreaField, Await, Btn, Checks, Dialog, Empty, ErrorNote, Head, Note, Table, Tabs, Tag, TextField, TxLink, onSubmit, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL } from '../../ui/warrant';
import type { OnChain } from './api';

type Ask = { op: 'block' } | { op: 'unblock'; account: string } | { op: 'suspend'; account: string; name: string };

export default function Enforcement() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const deny = useDenyList();
  const requesters = useRequesters();
  const [tab, setTab] = useTab(['deny', 'authorities'] as const, 'deny');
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
    if (ask!.op === 'suspend') {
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
  const open = (a: Ask) => { setAccount(''); setReason(''); setTried(false); act.setError(null); setAsk(a); };
  const submit = onSubmit(() => {
    setTried(true);
    if (reasonOk && (ask!.op !== 'block' || (valid && !already))) void act.run();
  });
  const close = () => setAsk(null);
  if (ctx?.org.kind !== 'operator') return <NotFound />;
  const reasonField = <AreaField label="Public reason" max={200} value={reason} onChange={setReason} help="Between 3 and 200 characters. Say what it rests on, and leave out personal details." error={tried && !reasonOk ? 'Write a reason that can be published.' : undefined} />;
  const foot = (label: string, kind: 'pri' | 'dng') => <><Btn onClick={close} disabled={act.busy}>Cancel</Btn><Btn kind={kind} submit="restrict" busy={act.busy}>{label}</Btn></>;

  return (
    <>
      <Head title="Restrictions" sub="Block an account, or stop an authority from filing. Everything here is public." />
      {last && <Note tone="ok" title={last.title}>The reason is on the public record. <TxLink tx={last.tx} /></Note>}
      <Tabs value={tab} onChange={setTab} tabs={[['deny', 'Blocked accounts', deny.data?.accounts.length], ['authorities', 'Authorities', requesters.data?.requesters.length]]} />
      {tab === 'deny' ? (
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
