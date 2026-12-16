import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { type Requester, useDenyList, useRequesters } from '../../lib/queries';
import { useTab } from '../../lib/useTab';
import { ago, dateTime } from '../../lib/format';
import { AccountLink, Country, Dialog, Empty, ErrorNote, Field, Icon, Loading, Note, PageHead, Spinner, Tabs, Tag, TxLink, useAction } from '../../ui/kit';
import { KIND_LABEL } from '../../ui/warrant';
import type { OnChain } from './api';

const ACCOUNT_RE = /^[GC][A-Z2-7]{55}$/;

export default function Enforcement() {
  const qc = useQueryClient();
  const deny = useDenyList();
  const requesters = useRequesters();
  const [tab, setTab] = useTab(['deny', 'authorities'] as const, 'deny');
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [suspending, setSuspending] = useState<Requester | null>(null);
  const [last, setLast] = useState<OnChain | null>(null);

  const deny_ = useAction(async (acct: string, why: string, remove: boolean) => {
    setLast(await api<OnChain>('/operator/deny-list', { account: acct, reason: why, remove }));
    setAccount('');
    setReason('');
    setAdding(false);
    setRemoving(null);
    await qc.invalidateQueries({ queryKey: ['deny'] });
  });
  const suspend = useAction(async (r: Requester, why: string) => {
    setLast(await api<OnChain>('/operator/requesters/suspend', { account: r.account, reason: why }));
    setReason('');
    setSuspending(null);
    await qc.invalidateQueries({ queryKey: ['requesters'] });
  });

  const all = requesters.data?.requesters ?? [];
  const denied = deny.data?.accounts ?? [];
  const close = () => {
    setAdding(false);
    setRemoving(null);
    setSuspending(null);
    setReason('');
    setAccount('');
  };

  return (
    <div className="stack-l">
      <PageHead
        title="Enforcement"
        sub={<>The deny list freezes an account’s confidential balance; a suspension stops an authority from filing. Both take effect at once and are public, with their reasons. <Link to="/public/deny-list">Public deny list</Link></>}
        actions={tab === 'deny' ? <button className="btn dng" onClick={() => setAdding(true)}><Icon name="ban" size={15} />Deny an account</button> : undefined}
      />
      {last && <Note tone="ok" title="Recorded on-chain">It appears on the public log. <TxLink tx={last.tx} /></Note>}

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['deny', 'Deny list', denied.length], ['authorities', 'Authorities', all.length]]} value={tab} onChange={setTab} />
        </div>
        {tab === 'deny' ? (
          deny.isLoading ? <Loading /> : !denied.length ? (
            <Empty icon="checkCircle" title="No account is denied" action={<button className="btn sec" onClick={() => setAdding(true)}>Deny an account</button>}>A denied account cannot send, receive or withdraw confidential USDC until it is removed.</Empty>
          ) : (
            <div className="scroll-x">
              <table className="t">
                <thead><tr><th>Account</th><th>Public reason</th><th>Since</th><th /></tr></thead>
                <tbody>
                  {denied.map((d) => (
                    <tr key={d.account}>
                      <th><AccountLink id={d.account} /></th>
                      <td>{d.reason}</td>
                      <td className="small nowrap"><span title={dateTime(d.at)}>{ago(d.at)}</span><span className="sub"><TxLink tx={d.tx} /></span></td>
                      <td className="right"><button className="btn sm sec" onClick={() => setRemoving(d.account)}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : requesters.isLoading ? <Loading /> : !all.length ? <Empty icon="landmark" title="No accredited authorities" /> : (
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Authority</th><th>Kind</th><th>Country</th><th>State</th><th /></tr></thead>
              <tbody>
                {all.map((r) => (
                  <tr key={r.account}>
                    <th>{r.name}<span className="sub">Accredited {ago(r.accreditedAt)}</span></th>
                    <td>{KIND_LABEL[r.kind]}</td>
                    <td><Country code={r.country} /></td>
                    <td>{r.status === 'active' ? <Tag tone="ok" icon="checkCircle">Active</Tag> : <><Tag tone="bad" icon="ban">Suspended</Tag>{r.suspension && <span className="sub">{r.suspension}</span>}</>}</td>
                    <td className="right">{r.status === 'active' && <button className="btn sm dng" onClick={() => setSuspending(r)}>Suspend</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === 'authorities' && <div className="card-f">Reinstating a suspended authority takes a new accreditation approved by two custodians.</div>}
      </section>

      {adding && (
        <Dialog
          title="Deny an account"
          sub="Its confidential balance is frozen at once. The account and your reason are published on the deny list."
          icon="ban"
          tone="bad"
          onClose={close}
          footer={<><button className="btn sec" onClick={close}>Cancel</button><button className="btn dng-solid" form="deny-add" disabled={deny_.busy || !ACCOUNT_RE.test(account.trim()) || reason.trim().length < 3}>{deny_.busy && <Spinner />}Deny account</button></>}
        >
          <form
            id="deny-add"
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              deny_.run(account.trim(), reason.trim(), false);
            }}
          >
            <Field label="Account" htmlFor="d-acct" error={account.trim() && !ACCOUNT_RE.test(account.trim()) ? 'A Stellar account (G…) or contract (C…) address.' : undefined}>
              <input id="d-acct" className="in mono" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="C… or G…" autoFocus spellCheck={false} />
            </Field>
            <Field label="Public reason" htmlFor="d-why" help="Cite the legal basis. Never include personal data.">
              <input id="d-why" className="in" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Sanctions designation (OFAC SDN, 2026-11-04)" />
            </Field>
            <ErrorNote error={deny_.error} />
          </form>
        </Dialog>
      )}

      {removing && (
        <Dialog
          title="Remove from the deny list"
          sub="The account can use its confidential balance again. The removal and its reason are public."
          icon="unlock"
          onClose={close}
          footer={<><button className="btn sec" onClick={close}>Cancel</button><button className="btn pri" form="deny-remove" disabled={deny_.busy || reason.trim().length < 3}>{deny_.busy && <Spinner />}Remove</button></>}
        >
          <form
            id="deny-remove"
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              deny_.run(removing, reason.trim(), true);
            }}
          >
            <div className="hash"><AccountLink id={removing} /></div>
            <Field label="Public reason for removal" htmlFor="d-rm"><input id="d-rm" className="in" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoFocus placeholder="e.g. Designation lifted 2026-12-01" /></Field>
            <ErrorNote error={deny_.error} />
          </form>
        </Dialog>
      )}

      {suspending && (
        <Dialog
          title={`Suspend ${suspending.name}?`}
          sub="It cannot file new warrants from now on, and cannot collect disclosures. Reinstating it takes a new accreditation by the custodians."
          icon="ban"
          tone="bad"
          onClose={close}
          footer={<><button className="btn sec" onClick={close}>Cancel</button><button className="btn dng-solid" form="suspend" disabled={suspend.busy || reason.trim().length < 3}>{suspend.busy && <Spinner />}Suspend authority</button></>}
        >
          <form
            id="suspend"
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              suspend.run(suspending, reason.trim());
            }}
          >
            <Field label="Public reason" htmlFor="s-why"><input id="s-why" className="in" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoFocus placeholder="e.g. Filed outside its jurisdiction (warrant #12)" /></Field>
            <ErrorNote error={suspend.error} />
          </form>
        </Dialog>
      )}
    </div>
  );
}
