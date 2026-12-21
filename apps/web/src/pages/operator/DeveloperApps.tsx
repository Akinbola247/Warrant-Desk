/** Warrant Desk staff: the products built on Warrant Desk, and suspending one. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type StaffApp, staffSetStatus, useStaffApps } from '../../lib/developers';
import { ago, dateTime } from '../../lib/format';
import { useOrgContext } from '../../lib/useOrg';
import { AreaField, Await, Btn, Dialog, Empty, ErrorNote, Head, Table, Tag, onSubmit, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';

const STATUS: Record<StaffApp['status'], [string, 'ok' | 'bad' | 'mut']> = { active: ['Active', 'ok'], suspended: ['Suspended', 'bad'], closed: ['Closed', 'mut'] };

export default function DeveloperApps() {
  const ctx = useOrgContext();
  const operator = ctx?.org.kind === 'operator';
  const apps = useStaffApps(operator);
  const qc = useQueryClient();
  const [ask, setAsk] = useState<{ app: StaffApp; op: 'suspend' | 'resume' } | null>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const act = useAction(async () => {
    await staffSetStatus(ask!.app.id, ask!.op, ask!.op === 'suspend' ? reason.trim() : undefined);
    await qc.invalidateQueries({ queryKey: ['staff-dev-apps'] });
    toast(ask!.op === 'suspend' ? `${ask!.app.name} is suspended` : `${ask!.app.name} is active again`);
    setAsk(null);
  });
  if (!operator) return <NotFound />;
  const reasonOk = reason.trim().length >= 3;
  return (
    <>
      <Head title="Developer apps" sub="Products that use Warrant Desk through the SDK. Suspending one refuses its keys at once; its users keep their accounts and money." />
      <Await q={apps} what="The apps could not be loaded">
        {({ apps: list }) => (list.length ? (
          <Table cols={['App', 'Owner', 'Allowed web addresses', 'n:Accounts', 'n:Transactions, 30 days', 'Status', '']} rows={list.map((a) => ({
            key: a.id,
            cells: [
              <><b>{a.name}</b><br /><span className="fine-i" title={dateTime(a.created_at)}>Made {ago(a.created_at)}</span></>,
              a.owner_name ? <>{a.owner_name}<br /><span className="fine-i">{a.owner_email}</span></> : '',
              a.allowed_origins.length ? a.allowed_origins.join(', ') : <span className="fine-i">None</span>,
              a.accounts.toLocaleString('en-GB'),
              a.transactions.toLocaleString('en-GB'),
              <><Tag tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Tag>{a.status_reason && <><br /><span className="fine-i">{a.status_reason}</span></>}</>,
              a.status === 'active' ? <Btn sm kind="dng" onClick={() => { setReason(''); setTried(false); act.setError(null); setAsk({ app: a, op: 'suspend' }); }}>Suspend</Btn>
                : a.status === 'suspended' ? <Btn sm onClick={() => { act.setError(null); setAsk({ app: a, op: 'resume' }); }}>Resume</Btn> : '',
            ],
          }))} />
        ) : <Empty icon="code" title="No developer apps yet">They appear here when someone creates one under Developers.</Empty>)}
      </Await>
      {ask && (
        <Dialog title={ask.op === 'suspend' ? `Suspend ${ask.app.name}?` : `Resume ${ask.app.name}?`} onClose={() => setAsk(null)} busy={act.busy}
          footer={<><Btn onClick={() => setAsk(null)} disabled={act.busy}>Cancel</Btn><Btn kind={ask.op === 'suspend' ? 'dng' : 'pri'} submit="app-status" busy={act.busy}>{ask.op === 'suspend' ? 'Suspend' : 'Resume'}</Btn></>}>
          <form id="app-status" onSubmit={onSubmit(() => { setTried(true); if (ask.op === 'resume' || reasonOk) void act.run(); })}>
            {ask.op === 'suspend' ? (
              <AreaField label="Reason" max={300} value={reason} onChange={setReason} help="The app’s team sees it, and so does every request their keys make." error={tried && !reasonOk ? 'Say why, in at least 3 characters.' : undefined} />
            ) : <p>Its keys work again straight away.</p>}
          </form>
          <ErrorNote error={act.error} />
        </Dialog>
      )}
    </>
  );
}
