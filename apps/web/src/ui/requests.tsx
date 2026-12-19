/** Requests waiting for approval on an organization's account, and approving them. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AccountRow } from '../lib/client';
import { useAccess } from '../lib/access';
import { dateTime, plural, usdc } from '../lib/format';
import { dateOfLedger, useLedgerClock } from '../lib/ledgers';
import type { Money } from '../lib/money';
import { type Line, type Request, approve, cancelRequest, describe, useRequests, viewingKey } from '../lib/requests';
import { Addr, Btn, ErrorNote, Flow, Note, Sec, Table, Tag, TxLink, toast, useAction } from './kit';

const STATUS: Record<Request['status'], [string, 'ok' | 'warn' | 'bad' | 'info' | 'mut']> = {
  waiting: ['Waiting', 'warn'],
  sending: ['Sending', 'info'],
  sent: ['Done', 'ok'],
  failed: ['Did not go through', 'bad'],
  cancelled: ['Cancelled', 'mut'],
  expired: ['Expired', 'mut'],
};

/** Who still has to approve, in words. */
function stillNeeded(r: Request): string {
  if (!r.needs) return '';
  const more = Math.max(0, r.needs.people - r.have);
  const creator = r.needs.admin && !r.creatorSigned;
  if (more === 0) return creator ? 'Needs the person who created the account.' : 'Ready to send.';
  return `Needs ${more === 1 ? 'one more officer' : `${more} more officers`}${creator ? ', including the person who created the account' : ''}.`;
}

function Lines({ lines }: { lines: Line[] }) {
  const money = lines.some((l) => l.amount !== undefined);
  if (!money) return <ul className="dots-l">{lines.map((l, i) => <li key={i}>{l.what}</li>)}</ul>;
  return (
    <Table
      cols={['What', 'To', 'n:Amount']}
      rows={lines.map((l, i) => ({
        key: i,
        cells: [
          <>{l.what}{l.problem && <span className="fe">{l.problem}</span>}</>,
          l.to ? <Addr id={l.to} /> : '',
          l.amount === null ? <span className="fine-i">Show the balance to see it</span> : l.amount !== undefined ? usdc(l.amount) : '',
        ],
      }))}
      foot={lines.length > 1 && lines.every((l) => typeof l.amount === 'bigint') ? <>Total: <b>{usdc(lines.reduce((s, l) => s + (l.amount as bigint), 0n))}</b></> : undefined}
    />
  );
}

function Card({ r, account, m, names, ledger, canSign }: { r: Request; account: AccountRow; m?: Money; names: Map<string, string>; ledger?: number; canSign: boolean }) {
  const qc = useQueryClient();
  const clock = useLedgerClock().data;
  const [lines, setLines] = useState<Line[] | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const spend = m?.wallet?.state.spend.v;
  const money = r.kind !== 'team';
  const open = r.status === 'waiting';

  // What the request does, read from its calls; private amounts once the balance is open.
  useEffect(() => {
    let gone = false;
    void (async () => {
      const vk = money && spend !== undefined ? await viewingKey(account).catch(() => undefined) : undefined;
      const out = await describe(r, { spend: open ? spend : undefined, vk: open ? vk : undefined, names });
      if (!gone) setLines(out);
    })().catch(() => !gone && setLines([]));
    return () => { gone = true; };
  }, [r, account, money, spend, open, names]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['approvals'] });
  const approveAction = useAction(async () => {
    setSteps([]);
    const out = await approve(account, r, ledger ?? 0, (s) => setSteps((x) => [...x, s]));
    await refresh();
    toast(out.status === 'sending' ? 'Approved. Sending it now.' : 'Approved. It still needs another officer.');
  });
  const cancelAction = useAction(async () => {
    await cancelRequest(r.id);
    await refresh();
    toast('Cancelled. Nothing was sent.');
  });

  const hidden = lines?.some((l) => l.amount === null);
  const problem = lines?.some((l) => l.problem);
  const [label, tone] = STATUS[r.status];
  const until = clock ? dateOfLedger(clock, r.validUntil) : null;
  return (
    <article className="prop">
      <div className="sec-h">
        <div><h3>{r.title}</h3><p>Asked by {r.createdBy ?? 'someone no longer here'}, {dateTime(r.createdAt)}</p></div>
        <Tag tone={tone}>{label}</Tag>
      </div>
      {lines === null ? <p className="fine">Reading what it does…</p> : <Lines lines={lines} />}
      <p className="fine">
        {r.approvedBy.length ? `Approved by ${r.approvedBy.join(' and ')}.` : 'Nobody has approved it yet.'} {open && stillNeeded(r)}
        {open && until && ` Open until ${dateTime(until.toISOString())}.`}
      </p>
      {r.status === 'sending' && <Note tone="info" title="Sending">{plural(r.items.length, 'transaction')}, in order. This takes a few seconds each.</Note>}
      {r.status === 'sent' && r.sent.length > 0 && <p className="fine">{r.sent.map((tx, i) => <TxLink key={tx} tx={tx}>{r.sent.length > 1 ? `Proof ${i + 1}` : 'Proof'}</TxLink>)}</p>}
      {(r.status === 'failed' || (r.status === 'sent' && r.error)) && <Note tone={r.status === 'failed' ? 'bad' : 'warn'} title={r.status === 'failed' ? 'It did not go through' : 'Sent, with a problem'}>{r.error}</Note>}
      {open && money && hidden && canSign && m && !m.wallet && (
        <Note tone="info" title="Show the balance to see the amounts" action={<Btn sm kind="pri" icon="eye" busy={m.busy} onClick={m.unlock}>Show balance</Btn>}>Private amounts are read with the account’s key, on this device.</Note>
      )}
      {problem && open && <Note tone="bad" title="This cannot go through as it is">Cancel it, then pay again from the current balance.</Note>}
      {(approveAction.busy || approveAction.error != null) && <Flow steps={steps} error={approveAction.error} />}
      <ErrorNote error={cancelAction.error} />
      {open && (r.canCancel || (canSign && !r.signedByMe)) && (
        <div className="acts">
          {canSign && !r.signedByMe && (
            <Btn kind="pri" icon="finger" busy={approveAction.busy} disabled={cancelAction.busy || lines === null || hidden || problem} onClick={() => approveAction.run()}>
              {r.items.length > 1 ? `Approve all ${r.items.length}` : 'Approve'}
            </Btn>
          )}
          {r.canCancel && <Btn busy={cancelAction.busy} disabled={approveAction.busy} onClick={() => cancelAction.run()}>Cancel request</Btn>}
        </div>
      )}
      {open && r.signedByMe && <p className="fine">You have approved this. {r.items.length > 1 ? 'They are' : 'It is'} sent once the others approve.</p>}
    </article>
  );
}

/**
 * The organization's requests waiting for approval, newest first, with the
 * last few closed ones below. `kinds` limits it to payments or to changes of
 * access; `m` reads private amounts and refreshes the balance once sent.
 */
export function Requests({ orgId, account, m, kinds, canSign }: { orgId: string; account: AccountRow; m?: Money; kinds: Request['kind'][]; canSign: boolean }) {
  const q = useRequests(orgId);
  const access = useAccess(orgId).data;
  const names = useMemo(() => {
    const n = new Map<string, string>();
    for (const x of access?.members ?? []) {
      if (x.personal) n.set(x.personal.address, x.name);
      if (x.access?.member) n.set(x.access.member, x.name);
    }
    return n;
  }, [access]);
  const all = (q.data?.approvals ?? []).filter((r) => kinds.includes(r.kind));
  const open = all.filter((r) => r.status === 'waiting' || r.status === 'sending');
  // A request seen open that has now been sent: the balance has changed.
  const seenOpen = useRef(new Set<string>());
  useEffect(() => {
    for (const r of all) {
      if (r.status === 'waiting' || r.status === 'sending') seenOpen.current.add(r.id);
      else if (seenOpen.current.delete(r.id) && r.status === 'sent') {
        toast(`${r.title}: done`);
        void m?.refresh();
      }
    }
  });
  const closed = all.filter((r) => r.status !== 'waiting' && r.status !== 'sending').slice(0, 5);
  if (!open.length && !closed.length) return null;
  return (
    <Sec title="Waiting for approval" sub={kinds.includes('team') && kinds.length === 1 ? 'Changes to who can sign need two people. Each approves with their own passkey; nothing changes until enough have.' : 'Payments from this account need two people. Each approves with their own passkey; nothing is sent until enough have.'}>
      {open.length === 0 && <p className="fine">Nothing is waiting.</p>}
      {open.map((r) => <Card key={r.id} r={r} account={account} m={m} names={names} ledger={q.data?.ledger} canSign={canSign} />)}
      {closed.length > 0 && (
        <details>
          <summary>Earlier requests</summary>
          <Table
            cols={['Request', 'Asked by', 'Outcome', 'When']}
            rows={closed.map((r) => ({
              key: r.id,
              cells: [
                r.title,
                r.createdBy ?? '',
                <><Tag tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Tag>{r.status === 'sent' && r.sent[0] && <> <TxLink tx={r.sent[r.sent.length - 1]}>Proof</TxLink></>}{r.error && <span className="fe">{r.error}</span>}</>,
                dateTime(r.closedAt ?? r.createdAt),
              ],
            }))}
          />
        </details>
      )}
    </Sec>
  );
}
