import { useState } from 'react';
import type { AccountRow } from '../../lib/client';
import { useAccess } from '../../lib/access';
import { useMoney } from '../../lib/money';
import { type OrgDetail, useOrg } from '../../lib/queries';
import { useSeen } from '../../lib/seen';
import { type OrgContext, useOrgContext } from '../../lib/useOrg';
import { Btn, Failed, Head, Note, SetupList } from '../../ui/kit';
import { Activity, HoldNote, MoneyDialogs, type MoneyDialog, MoneyLoading, MoneyPanel } from '../../ui/money';
import { BankTransfers } from '../../ui/bank';
import { Requests } from '../../ui/requests';
import { isOpenPayment, useRequests } from '../../lib/requests';
import { NotFound } from '../../ui/shell';
import { CreateAccount } from './CreateAccount';

function Setup({ ctx, detail, on, turnOn, onHide }: { ctx: OrgContext; detail: OrgDetail; on: boolean | null; turnOn?: () => void; onHide: () => void }) {
  const access = useAccess(ctx.org.id).data;
  const base = `/org/${ctx.org.id}`;
  const me = ctx.me.verification.status === 'approved';
  const v = detail.verification;
  const done = v.status === 'approved';
  const signers = access?.members.filter((m) => m.creator || m.access).length ?? 0;
  const items = [
    { title: 'Create the business account', body: `An account on Stellar for ${ctx.org.legal_name}.`, done: ctx.account?.status === 'deployed', waiting: true },
    { title: 'Turn on private payments', body: 'Lets people pay the business, and lets it pay them.', done: on === true, waiting: !turnOn || on === null, action: on === false && turnOn && <Btn sm kind="pri" onClick={turnOn}>Turn on</Btn> },
    { title: 'Verify your own identity', body: 'The person who sends the business details must be verified. About 2 minutes.', done: me || done, action: <Btn sm to="/verify">Verify</Btn> },
    {
      title: 'Send the business details', done, waiting: v.status === 'pending',
      body: v.status === 'pending' ? 'Sent. Warrant Desk is checking them. We will email you.' : v.status === 'retry' ? 'One correction is needed. Open it to see what Warrant Desk wrote.' : 'Registration number, register and address. This opens payroll and removes the monthly limit.',
      action: v.status !== 'pending' && <Btn sm kind={me ? 'pri' : 'sec'} to={`${base}?tab=verify`}>{v.status === 'retry' ? 'Correct it' : 'Add details'}</Btn>,
    },
    { title: 'Choose who else can sign', body: 'Optional. Officers need signing access before they can pay or run payroll.', done: signers > 1, action: <Btn sm to={`${base}?tab=signing`}>Choose</Btn> },
  ];
  return <SetupList items={items} onHide={on && done ? onHide : undefined} />;
}

function Money({ ctx, detail, account }: { ctx: OrgContext; detail: OrgDetail; account: AccountRow }) {
  const business = ctx.org.kind === 'business';
  const team = business && ctx.org.role !== 'member';
  const requests = useRequests(ctx.org.id, team);
  // While a payment waits for approval, the balance must stay as it was proved against.
  const waiting = team && Boolean(requests.data?.approvals.some(isOpenPayment));
  const m = useMoney(account, ctx.canSign, { paused: waiting || (team && requests.isPending) });
  const [open, show] = useState<MoneyDialog>(null);
  const [seen, mark] = useSeen(ctx.me.user.id);
  const key = `hide-setup-${ctx.org.id}`;
  const access = useAccess(ctx.org.id).data;
  const signer = access?.members.find((x) => x.creator)?.name ?? 'the person who created the account';
  const verified = detail.verification.status === 'approved';
  const live = account.status === 'deployed';
  return (
    <>
      <HoldNote m={m} />
      {live && !ctx.canSign && (ctx.org.role === 'member'
        ? <Note tone="info" title="You can look, but not pay">You are a member of {ctx.org.legal_name}. Amounts stay hidden from members. Ask {signer} if you need to make payments.</Note>
        : <Note tone="warn" title="You don’t have signing access yet" action={<Btn sm kind="pri" to={`/org/${ctx.org.id}?tab=signing`}>Get signing access</Btn>}>Your role lets you act for the business, but paying also needs signing access from {signer}.</Note>)}
      {business && ctx.isAdmin && (ctx.canSign || !live) && m.hold !== 'blocked' && !seen[key] && !(m.on && verified) && (
        <Setup ctx={ctx} detail={detail} on={m.on} turnOn={m.hold || m.busy ? undefined : () => show('turnon')} onHide={() => mark(key)} />
      )}
      {live && m.hold !== 'council' && (
        <>
          {team && <Requests orgId={ctx.org.id} account={account} m={m} kinds={['pay', 'withdraw', 'bank', 'payroll']} canSign={ctx.canSign} />}
          <MoneyPanel m={m} show={show} verified={verified} verifyTo={`/org/${ctx.org.id}?tab=verify`} canVerify={business && ctx.isAdmin} waiting={waiting} />
          {ctx.canSign && <BankTransfers m={m} onResume={(id) => show(`bankout:${id}`)} />}
          <Activity m={m} show={show}>Payments and payroll from this account will be listed here.</Activity>
        </>
      )}
      <MoneyDialogs m={m} open={open} show={show} faucetTo={`/org/${ctx.org.id}/faucet`} />
    </>
  );
}

export default function OrgWallet() {
  const ctx = useOrgContext();
  const detail = useOrg(ctx?.org.id ?? '');
  if (!ctx) return <NotFound />;
  const pay = ctx.canSign && ctx.org.kind === 'business' && detail.data?.verification.status === 'approved';
  return (
    <>
      <Head title="Money" sub={ctx.org.legal_name} actions={pay && <Btn icon="people" to={`/org/${ctx.org.id}/payroll`}>Run payroll</Btn>} />
      {!ctx.account ? <CreateAccount ctx={ctx} />
        : detail.data ? <Money key={ctx.account.address} ctx={ctx} detail={detail.data} account={ctx.account} />
          : detail.isError ? <Failed what="The balance could not be loaded" retry={() => detail.refetch()} /> : <MoneyLoading />}
    </>
  );
}
