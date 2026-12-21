/** One app in the developer console: keys, accounts, events, webhooks, team, usage and settings. */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, chain } from '../../lib/client';
import {
  type DevAppDetail, type DevEndpoint, type DevEvent, type DevKey, FN_LABEL, type NewKey, ROLE_ABOUT, ROLE_LABEL, apiUrl, devAccounts, devApi, devEvents,
  useDevApp, useDevDeliveries, useDevEndpoints, useDevMembers, useDevUsage, useEventTypes,
} from '../../lib/developers';
import { ago, dateTime, plural } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { useTab } from '../../lib/useTab';
import {
  AccountLink, AddrFull, Await, Btn, Check, Checks, Dialog, Empty, ErrorNote, Head, KV, Lnk, Note, Sec, SelectField, Table, Tabs, Tag, TextField, TxLink,
  onSubmit, toast, useAction,
} from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { Code, KeyReveal, OriginsField, Stat, parseOrigins } from './parts';

const TABS = ['start', 'keys', 'webhooks', 'accounts', 'events', 'usage', 'team', 'settings'] as const;
type Tab = (typeof TABS)[number];

const xlm = (stroops: string | number) => `${(Number(stroops) / 1e7).toLocaleString('en-GB', { maximumFractionDigits: 4 })} XLM`;

export default function AppDetail() {
  const { id = '' } = useParams();
  const q = useDevApp(id);
  const [tab, setTab] = useTab(TABS, 'start');
  if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 400)) return <NotFound />;
  return (
    <Await q={q} what="The app could not be loaded">
      {(d) => {
        const admin = d.role !== 'viewer' && d.app.status !== 'closed';
        const owner = d.role === 'owner' && d.app.status !== 'closed';
        return (
          <>
            <Head
              back={['Developers', '/developers']}
              title={d.app.name}
              sub={<>App ID <code>{d.app.id}</code> · {ROLE_LABEL[d.role]}</>}
              actions={<Btn icon="doc" href="/developers/docs" label="Documentation, opens in a new tab">Documentation</Btn>}
            />
            {d.app.status === 'suspended' && (
              <Note tone="bad" title="Warrant Desk has suspended this app">
                Its keys are refused until it is resumed{d.app.status_reason ? `. The reason given: ${d.app.status_reason}` : ''}. People keep their accounts and money.
              </Note>
            )}
            {d.app.status === 'closed' && <Note tone="mut" title="This app is closed">Its keys and webhooks no longer work. People keep their accounts and money, and can still use them through Warrant Desk.</Note>}
            <Tabs fold="In this app" value={tab} onChange={setTab} tabs={[
              ['start', 'Get started'], ['keys', 'API keys'], ['webhooks', 'Webhooks', d.stats.failed_deliveries || undefined],
              ['accounts', 'Accounts', d.stats.accounts || undefined], ['events', 'Events'], ['usage', 'Usage'], ['team', 'Team'], ['settings', 'Settings'],
            ]} />
            {tab === 'start' && <Start d={d} go={setTab} />}
            {tab === 'keys' && <Keys d={d} admin={admin} />}
            {tab === 'accounts' && <Accounts id={id} />}
            {tab === 'events' && <Events id={id} />}
            {tab === 'webhooks' && <Webhooks id={id} admin={admin} />}
            {tab === 'team' && <Team id={id} owner={owner} />}
            {tab === 'usage' && <Usage id={id} />}
            {tab === 'settings' && <Settings d={d} admin={admin} owner={owner} />}
          </>
        );
      }}
    </Await>
  );
}

// ---------------------------------------------------------------- get started

function Start({ d, go }: { d: DevAppDetail; go: (t: Tab) => void }) {
  const pk = d.keys.find((k) => k.kind === 'publishable' && !k.revoked_at)?.token ?? 'pk_test_…';
  const used = d.keys.some((k) => k.last_used_at);
  const s = d.stats;
  return (
    <>
      <div className="statg">
        <Stat label="Accounts" value={s.accounts.toLocaleString('en-GB')} foot={`${s.ready.toLocaleString('en-GB')} on Stellar`} />
        <Stat label="Transactions, 30 days" value={s.transactions.toLocaleString('en-GB')} foot={`${xlm(s.fees)} in fees, paid by Warrant Desk`} />
        <Stat label="Webhook endpoints" value={s.endpoints} foot={s.failed_deliveries ? `${plural(s.failed_deliveries, 'failed delivery', 'failed deliveries')} this week` : 'No failed deliveries this week'} />
      </div>
      <Sec title="Set up">
        <Checks items={[
          [d.app.allowed_origins.length ? 'ok' : 'todo', 'Allow your site', d.app.allowed_origins.length ? d.app.allowed_origins.join(', ') : <>Add the web addresses your pages run on, under <Lnk onClick={() => go('settings')}>Settings</Lnk>. Until then, browsers are refused.</>],
          [used ? 'ok' : 'todo', 'Make your first call', used ? 'Your keys have been used.' : 'Install the SDK and connect with your publishable key, as below.'],
          [s.accounts ? 'ok' : 'todo', 'Create an account', s.accounts ? plural(s.accounts, 'account') + ' so far.' : 'Your user makes a passkey on your site; their account is created on Stellar in a few seconds.'],
          [s.endpoints ? 'ok' : 'todo', 'Receive events on your server', s.endpoints ? plural(s.endpoints, 'endpoint') + ' receiving events.' : <>Add a webhook endpoint under <Lnk onClick={() => go('webhooks')}>Webhooks</Lnk>, and check each signature with the server SDK.</>],
        ]} />
      </Sec>
      <Sec title="Quickstart" sub="Your web page: an account, a private balance and a payment.">
        <Code lang="Install">{`npm install ${apiUrl()}/sdk/warrant-desk-client.tgz ${apiUrl()}/sdk/warrant-desk-server.tgz`}</Code>
        <Code lang="TypeScript, in the browser">{`import { WarrantDesk } from '@warrant-desk/client';

const wd = await WarrantDesk.connect({
  publishableKey: '${pk}',
  apiUrl: '${apiUrl()}',
});

// A passkey on your site, and the account it controls.
const account = await wd.createAccount({ name: 'ada@example.com' });
await account.ready();
await account.enablePayments();        // once per account
${chain.network === 'testnet' ? 'await account.faucet();                // 10 test USDC\n' : ''}await account.moveIn();                // public USDC becomes private
await account.pay('C…', '2.50');       // the amount is encrypted
const { available } = await account.balance();`}</Code>
        <Code lang="TypeScript, on your server">{`import { WarrantDeskServer, verifyWebhook } from '@warrant-desk/server';

const wd = new WarrantDeskServer({ secretKey: process.env.WD_SECRET_KEY!, apiUrl: '${apiUrl()}' });
const accounts = await wd.accounts.list();

// In your webhook handler, with the raw request body:
const event = verifyWebhook(rawBody, req.headers['wd-signature'], process.env.WD_WEBHOOK_SECRET!);`}</Code>
        <p className="fine">The full example, with a page and a webhook server, is in the repository under examples/quickstart. <Lnk href="/developers/docs">Read the documentation</Lnk>.</p>
      </Sec>
    </>
  );
}

// ---------------------------------------------------------------- keys

type KeyAsk = { op: 'new' } | { op: 'roll' | 'revoke'; k: DevKey };

function Keys({ d, admin }: { d: DevAppDetail; admin: boolean }) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<KeyAsk | null>(null);
  const [shown, setShown] = useState<NewKey | null>(null);
  const [kind, setKind] = useState<DevKey['kind']>('secret');
  const [label, setLabel] = useState('');
  const act = useAction(async () => {
    if (!ask) return;
    if (ask.op === 'revoke') {
      await devApi.revokeKey(d.app.id, ask.k.id);
      toast('The key is revoked');
    } else {
      setShown(ask.op === 'roll' ? await devApi.rollKey(d.app.id, ask.k.id) : await devApi.createKey(d.app.id, kind, label.trim() || undefined));
    }
    await qc.invalidateQueries({ queryKey: ['dev-app', d.app.id] });
    setAsk(null);
  });
  const open = (a: KeyAsk) => { act.setError(null); setLabel(''); setKind('secret'); setAsk(a); };
  const live = d.keys.filter((k) => !k.revoked_at);
  const gone = d.keys.filter((k) => k.revoked_at);
  const row = (k: DevKey) => ({
    key: k.id,
    cells: [
      <><b>{k.kind === 'secret' ? 'Secret' : 'Publishable'}</b>{k.label && <><br /><span className="fine-i">{k.label}</span></>}</>,
      k.token ? <code>{k.token}</code> : <code>{k.hint}</code>,
      k.revoked_at ? `Revoked ${ago(k.revoked_at)}` : k.last_used_at ? ago(k.last_used_at) : 'Not yet',
      <span title={dateTime(k.created_at)}>{ago(k.created_at)}</span>,
      k.revoked_at ? '' : (
        <span className="acts">
          {k.token && <Btn sm icon="copy" onClick={() => navigator.clipboard.writeText(k.token!).then(() => toast('Copied'))}>Copy</Btn>}
          {admin && <Btn sm icon="refresh" onClick={() => open({ op: 'roll', k })}>Roll</Btn>}
          {admin && <Btn sm kind="dng" onClick={() => open({ op: 'revoke', k })}>Revoke</Btn>}
        </span>
      ),
    ],
  });
  return (
    <>
      <Sec title="Keys in use" sub="The publishable key goes in your web pages and works only from your allowed web addresses. The secret key is for your server." right={admin && <Btn kind="pri" icon="plus" onClick={() => open({ op: 'new' })}>New key</Btn>}>
        {live.length ? <Table cols={['Key', 'Value', 'Last used', 'Made', '']} rows={live.map(row)} /> : <Empty icon="key" title="No keys in use">Make a key to connect your product.</Empty>}
      </Sec>
      {gone.length > 0 && <Sec title="Revoked"><Table cols={['Key', 'Value', 'Revoked', 'Made', '']} rows={gone.map(row)} /></Sec>}
      {ask && (
        <Dialog
          title={ask.op === 'new' ? 'New key' : ask.op === 'roll' ? 'Roll this key?' : 'Revoke this key?'}
          onClose={() => setAsk(null)}
          busy={act.busy}
          footer={<><Btn onClick={() => setAsk(null)} disabled={act.busy}>Cancel</Btn><Btn kind={ask.op === 'revoke' ? 'dng' : 'pri'} busy={act.busy} onClick={() => void act.run()}>{ask.op === 'new' ? 'Make key' : ask.op === 'roll' ? 'Roll key' : 'Revoke key'}</Btn></>}
        >
          {ask.op === 'new' ? (
            <>
              <SelectField label="Kind" value={kind} onChange={(v) => setKind(v as DevKey['kind'])} options={[['secret', 'Secret: for your server'], ['publishable', 'Publishable: for your web pages']]} />
              <TextField label="Label" optional value={label} onChange={setLabel} max={60} help="To tell keys apart, like “Production server”." />
            </>
          ) : ask.op === 'roll' ? (
            <p>A new key replaces <code>{ask.k.token ?? ask.k.hint}</code>. The old one stops working at once, so update {ask.k.kind === 'secret' ? 'your server' : 'your pages'} straight after.</p>
          ) : (
            <p><code>{ask.k.token ?? ask.k.hint}</code> stops working at once. This cannot be undone.</p>
          )}
          <ErrorNote error={act.error} />
        </Dialog>
      )}
      {shown && (
        <Dialog title="Your new key" onClose={() => setShown(null)} footer={<Btn kind="pri" onClick={() => setShown(null)}>{shown.kind === 'secret' ? 'I saved it' : 'Done'}</Btn>}>
          <KeyReveal k={shown} />
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- accounts

const ACCOUNT_STATUS: Record<string, [string, 'ok' | 'warn' | 'bad']> = { deployed: ['On Stellar', 'ok'], pending: ['Being created', 'warn'], failed: ['Failed', 'bad'] };

function Accounts({ id }: { id: string }) {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const list = useInfiniteQuery({
    queryKey: ['dev-accounts', id, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => devAccounts(id, { q, after: pageParam, limit: 25 }),
    getNextPageParam: (last) => (last.accounts.length === 25 ? last.accounts[24].created_at : undefined),
  });
  const rows = list.data?.pages.flatMap((p) => p.accounts) ?? [];
  return (
    <Sec title="Accounts" sub="Every account made through this app. Balances and payment amounts are private: only the person can read them.">
      <TextField label="Search" mode="search" value={search} onChange={setSearch} placeholder="Address or your reference" />
      <Await q={{ ...list, data: list.data ? rows : undefined }} what="The accounts could not be loaded">
        {(r) => (r.length ? (
          <>
            <Table cols={['Account', 'Your reference', 'Status', 'Private payments', 'Made']} rows={r.map((a) => ({
              key: a.address,
              cells: [
                <AccountLink id={a.address} />,
                a.reference ?? <span className="fine-i">None</span>,
                <><Tag tone={ACCOUNT_STATUS[a.status]?.[1]}>{ACCOUNT_STATUS[a.status]?.[0] ?? a.status}</Tag>{a.status !== 'deployed' && a.last_error && <><br /><span className="fine-i">{a.last_error}</span></>}</>,
                a.payments_enabled ? 'On' : 'Off',
                <span title={dateTime(a.created_at)}>{ago(a.created_at)}</span>,
              ],
            }))} foot="Set a reference from your server, to link an account to your own user: PATCH /v1/accounts/{address}." />
            {list.hasNextPage && <Btn busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Show more</Btn>}
          </>
        ) : (
          <Empty icon="people" title={q ? 'No account matches' : 'No accounts yet'}>{q ? 'Try part of the address or your reference.' : 'Accounts appear here when your users create them with the client SDK.'}</Empty>
        ))}
      </Await>
    </Sec>
  );
}

// ---------------------------------------------------------------- events

function Events({ id }: { id: string }) {
  const types = useEventTypes();
  const [type, setType] = useState('');
  const [open, setOpen] = useState<DevEvent | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['dev-events', id, type],
    initialPageParam: undefined as string | undefined,
    refetchInterval: 15_000,
    queryFn: ({ pageParam }) => devEvents(id, { type: type || undefined, after: pageParam, limit: 25 }),
    getNextPageParam: (last) => (last.events.length === 25 ? last.events[24].created : undefined),
  });
  const rows = list.data?.pages.flatMap((p) => p.events) ?? [];
  const about = types.data?.types ?? {};
  return (
    <Sec title="Events" sub="What happened to your app’s accounts, newest first. The same events go to your webhook endpoints. Payment amounts are never included.">
      <SelectField label="Type" value={type} onChange={setType} options={[['', 'All types'], ...Object.keys(about).map((t) => [t, t] as [string, string])]} />
      <Await q={{ ...list, data: list.data ? rows : undefined }} what="The events could not be loaded">
        {(r) => (r.length ? (
          <>
            <Table cols={['Event', 'Account', 'When', '']} rows={r.map((e) => ({
              key: e.id,
              cells: [
                <><code>{e.type}</code><br /><span className="fine-i">{about[e.type]}</span></>,
                typeof e.data.account === 'string' ? <AccountLink id={e.data.account} /> : '',
                <span title={dateTime(e.created)}>{ago(e.created)}</span>,
                <Btn sm onClick={() => setOpen(e)}>Open</Btn>,
              ],
            }))} />
            {list.hasNextPage && <Btn busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Show more</Btn>}
          </>
        ) : (
          <Empty icon="log" title="No events yet">Events appear when your users create accounts, pay, or when an authority files a warrant about one of them.</Empty>
        ))}
      </Await>
      {open && (
        <Dialog side title={open.type} sub={dateTime(open.created)} onClose={() => setOpen(null)} footer={<Btn onClick={() => setOpen(null)}>Close</Btn>}>
          <p>{about[open.type]}</p>
          <KV rows={[['Event ID', <code>{open.id}</code>], typeof open.data.tx === 'string' && ['Transaction', <TxLink tx={open.data.tx} />]]} />
          <h3>As delivered</h3>
          <pre className="jsonv">{JSON.stringify(open, null, 2)}</pre>
        </Dialog>
      )}
    </Sec>
  );
}

// ---------------------------------------------------------------- webhooks

const DELIVERY: Record<string, [string, 'ok' | 'warn' | 'bad']> = { succeeded: ['Delivered', 'ok'], pending: ['Retrying', 'warn'], failed: ['Failed', 'bad'] };

function Webhooks({ id, admin }: { id: string; admin: boolean }) {
  const eps = useDevEndpoints(id);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const current = eps.data?.endpoints.find((e) => e.id === open) ?? null;
  return (
    <>
      <Sec title="Webhook endpoints" sub="Warrant Desk posts each event to your server, signed with the endpoint’s secret, and tries again for up to a day and a half if your server does not answer 2xx." right={admin && <Btn kind="pri" icon="plus" onClick={() => setAdding(true)}>Add endpoint</Btn>}>
        <Await q={eps} what="The endpoints could not be loaded">
          {({ endpoints }) => (endpoints.length ? (
            <Table cols={['Endpoint', 'Events', 'Last delivery', '']} rows={endpoints.map((e) => ({
              key: e.id,
              cells: [
                <><code>{e.url}</code>{e.description && <><br /><span className="fine-i">{e.description}</span></>}{!e.enabled && <> <Tag>Off</Tag></>}</>,
                e.events.length ? plural(e.events.length, 'type') : 'All',
                e.last ? <><Tag tone={DELIVERY[e.last.status][1]}>{DELIVERY[e.last.status][0]}</Tag> <span className="fine-i">{ago(e.last.at)}</span></> : <span className="fine-i">None yet</span>,
                <Btn sm onClick={() => setOpen(e.id)}>Open</Btn>,
              ],
            }))} />
          ) : (
            <Empty icon="server" title="No endpoints" action={admin && <Btn kind="pri" onClick={() => setAdding(true)}>Add endpoint</Btn>}>
              {chain.network === 'testnet' && window.location.hostname === 'localhost' ? 'This Warrant Desk runs on your machine, so it can deliver to http://localhost.' : 'Endpoints must be public https addresses.'}
            </Empty>
          ))}
        </Await>
      </Sec>
      {adding && <EndpointForm id={id} onClose={() => setAdding(false)} onMade={(e) => { setAdding(false); setOpen(e.id); }} />}
      {current && <Endpoint id={id} ep={current} admin={admin} onClose={() => setOpen(null)} />}
    </>
  );
}

function EventPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const types = useEventTypes();
  const all = Object.keys(types.data?.types ?? {}).filter((t) => t !== 'ping');
  return (
    <fieldset className="fld">
      <legend>Events to send</legend>
      <Check checked={!value.length} onChange={(v) => onChange(v ? [] : all.slice())}>All events, including ones added later</Check>
      {value.length > 0 && (
        <div className="evtypes">
          {all.map((t) => <Check key={t} checked={value.includes(t)} onChange={(v) => onChange(v ? [...value, t] : value.filter((x) => x !== t))}><code>{t}</code></Check>)}
        </div>
      )}
    </fieldset>
  );
}

function EndpointForm({ id, ep, onClose, onMade }: { id: string; ep?: DevEndpoint; onClose: () => void; onMade?: (e: DevEndpoint) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(ep?.url ?? '');
  const [description, setDescription] = useState(ep?.description ?? '');
  const [events, setEvents] = useState<string[]>(ep?.events ?? []);
  const [tried, setTried] = useState(false);
  const urlOk = /^https?:\/\/\S+$/.test(url.trim());
  const save = useAction(async () => {
    if (ep) {
      await devApi.updateEndpoint(id, ep.id, { url: url.trim(), events, description: description.trim() || null });
      toast('Endpoint saved');
    } else {
      const made = await devApi.addEndpoint(id, url.trim(), events, description.trim() || undefined);
      onMade?.(made);
    }
    await qc.invalidateQueries({ queryKey: ['dev-endpoints', id] });
    if (ep) onClose();
  });
  return (
    <Dialog title={ep ? 'Change endpoint' : 'Add endpoint'} onClose={onClose} busy={save.busy}
      footer={<><Btn onClick={onClose} disabled={save.busy}>Cancel</Btn><Btn kind="pri" submit="endpoint" busy={save.busy}>{ep ? 'Save' : 'Add endpoint'}</Btn></>}>
      <form id="endpoint" onSubmit={onSubmit(() => { setTried(true); if (urlOk) void save.run(); })}>
        <TextField label="URL" mono value={url} onChange={setUrl} max={500} placeholder="https://api.example.com/warrant-desk/webhooks" error={tried && !urlOk ? 'Enter the full address, starting with https://.' : undefined} />
        <TextField label="Description" optional value={description} onChange={setDescription} max={200} />
        <EventPicker value={events} onChange={setEvents} />
      </form>
      <ErrorNote error={save.error} />
    </Dialog>
  );
}

function Endpoint({ id, ep, admin, onClose }: { id: string; ep: DevEndpoint; admin: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const deliveries = useDevDeliveries(id, ep.id);
  const [secret, setSecret] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'roll' | 'remove' | null>(null);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['dev-endpoints', id] }), qc.invalidateQueries({ queryKey: ['dev-deliveries', id, ep.id] })]);
  const act = useAction(async (what: 'reveal' | 'roll' | 'test' | 'toggle' | 'remove' | { retry: string }) => {
    if (what === 'reveal') setSecret((await devApi.secret(id, ep.id)).secret);
    else if (what === 'roll') {
      setSecret((await devApi.rollSecret(id, ep.id)).secret);
      setConfirm(null);
      toast('New signing secret made. Update your server');
    } else if (what === 'test') {
      const r = await devApi.test(id, ep.id);
      toast(r.status === 'succeeded' ? `Your server answered ${r.responseStatus}` : `Not delivered: ${r.error ?? `your server answered ${r.responseStatus}`}`);
    } else if (what === 'toggle') {
      await devApi.updateEndpoint(id, ep.id, { enabled: !ep.enabled });
      toast(ep.enabled ? 'Deliveries paused' : 'Deliveries resumed');
    } else if (what === 'remove') {
      await devApi.removeEndpoint(id, ep.id);
      await refresh();
      toast('Endpoint removed');
      onClose();
      return;
    } else {
      const r = await devApi.retry(id, what.retry);
      toast(r.status === 'succeeded' ? 'Delivered' : `Not delivered: ${r.error ?? `your server answered ${r.responseStatus}`}`);
    }
    await refresh();
  });
  return (
    <Dialog side title="Webhook endpoint" sub={ep.url} onClose={onClose} busy={act.busy} footer={<Btn onClick={onClose}>Close</Btn>}>
      <KV rows={[
        ['Sends', ep.events.length ? ep.events.join(', ') : 'All events'],
        ['Status', ep.enabled ? 'On' : 'Paused: nothing is sent'],
        ep.description ? ['Description', ep.description] : null,
        ['Added', dateTime(ep.created_at)],
      ]} />
      {admin && (
        <div className="acts">
          <Btn sm kind="pri" icon="out" busy={act.busy} onClick={() => void act.run('test')}>Send a test event</Btn>
          <Btn sm icon="edit" onClick={() => setEditing(true)}>Change</Btn>
          <Btn sm onClick={() => void act.run('toggle')}>{ep.enabled ? 'Pause' : 'Resume'}</Btn>
          <Btn sm kind="dng" onClick={() => setConfirm('remove')}>Remove</Btn>
        </div>
      )}
      <ErrorNote error={act.error} />
      {admin && (
        <>
          <h3>Signing secret</h3>
          <p className="fine">Check each delivery’s WD-Signature header with it, using the server SDK’s verifyWebhook.</p>
          {secret ? <AddrFull value={secret} what="signing secret" /> : <Btn sm icon="eye" onClick={() => void act.run('reveal')}>Show secret</Btn>}
          {' '}<Btn sm icon="refresh" onClick={() => setConfirm('roll')}>Roll secret</Btn>
        </>
      )}
      <h3>Recent deliveries</h3>
      <Await q={deliveries} what="The deliveries could not be loaded">
        {({ deliveries: list }) => (list.length ? (
          <Table cols={['Event', 'Result', 'Tries', '']} rows={list.map((x) => ({
            key: x.id,
            cells: [
              <><code>{x.type}</code><br /><span className="fine-i" title={dateTime(x.created_at)}>{ago(x.created_at)}</span></>,
              <><Tag tone={DELIVERY[x.status][1]}>{DELIVERY[x.status][0]}</Tag>{' '}<span className="fine-i">{x.response_status ? `HTTP ${x.response_status}` : x.error ?? ''}{x.status === 'pending' && x.next_attempt_at ? `, next try ${ago(x.next_attempt_at)}` : ''}</span></>,
              x.attempts,
              admin && x.status !== 'succeeded' ? <Btn sm onClick={() => void act.run({ retry: x.id })}>Try now</Btn> : '',
            ],
          }))} />
        ) : <p className="fine">None yet. Send a test event to try the endpoint.</p>)}
      </Await>
      {editing && <EndpointForm id={id} ep={ep} onClose={() => setEditing(false)} />}
      {confirm && (
        <Dialog title={confirm === 'roll' ? 'Roll the signing secret?' : 'Remove this endpoint?'} onClose={() => setConfirm(null)} busy={act.busy}
          footer={<><Btn onClick={() => setConfirm(null)} disabled={act.busy}>Cancel</Btn><Btn kind="dng" busy={act.busy} onClick={() => void act.run(confirm)}>{confirm === 'roll' ? 'Roll secret' : 'Remove'}</Btn></>}>
          <p>{confirm === 'roll' ? 'Deliveries are signed with the new secret straight away. Your server refuses them until you update it.' : 'Nothing more is sent to it, and its delivery history is deleted.'}</p>
          <ErrorNote error={act.error} />
        </Dialog>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- team

function Team({ id, owner }: { id: string; owner: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const me = useMe().data;
  const members = useDevMembers(id);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [tried, setTried] = useState(false);
  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());
  const refresh = () => qc.invalidateQueries({ queryKey: ['dev-members', id] });
  const add = useAction(async () => {
    const m = await devApi.addMember(id, email.trim(), role);
    await refresh();
    toast(`${m.name} is on the team`);
    setAdding(false);
  });
  const change = useAction(async (userId: string, op: 'admin' | 'viewer' | 'remove') => {
    if (op === 'remove') await devApi.removeMember(id, userId);
    else await devApi.setRole(id, userId, op);
    if (op === 'remove' && userId === me?.user.id) {
      await qc.invalidateQueries({ queryKey: ['dev-apps'] });
      nav('/developers');
      return;
    }
    await refresh();
  });
  return (
    <Sec title="Team" sub="People with a Warrant Desk account who work on this app." right={owner && <Btn kind="pri" icon="plus" onClick={() => { setEmail(''); setTried(false); add.setError(null); setAdding(true); }}>Add someone</Btn>}>
      <ErrorNote error={change.error} />
      <Await q={members} what="The team could not be loaded">
        {({ members: list }) => (
          <Table cols={['Name', 'Role', 'Added', '']} rows={list.map((m) => ({
            key: m.user_id,
            cells: [
              <><b>{m.name}</b><br /><span className="fine-i">{m.email}</span></>,
              owner && m.role !== 'owner'
                ? <SelectField label={`Role of ${m.name}`} value={m.role} onChange={(v) => void change.run(m.user_id, v as 'admin' | 'viewer')} options={[['admin', 'Admin'], ['viewer', 'Viewer']]} />
                : <span title={ROLE_ABOUT[m.role]}>{ROLE_LABEL[m.role]}</span>,
              ago(m.added_at),
              m.role !== 'owner' && (owner || m.user_id === me?.user.id) ? <Btn sm kind="dng" busy={change.busy} onClick={() => void change.run(m.user_id, 'remove')}>{m.user_id === me?.user.id ? 'Leave' : 'Remove'}</Btn> : '',
            ],
          }))} foot="Owner: everything, including the team and closing the app. Admin: keys, webhooks and settings. Viewer: reads accounts, events and usage." />
        )}
      </Await>
      {adding && (
        <Dialog title="Add someone to the team" onClose={() => setAdding(false)} busy={add.busy}
          footer={<><Btn onClick={() => setAdding(false)} disabled={add.busy}>Cancel</Btn><Btn kind="pri" submit="member" busy={add.busy}>Add</Btn></>}>
          <form id="member" onSubmit={onSubmit(() => { setTried(true); if (emailOk) void add.run(); })}>
            <TextField label="Email" type="email" mode="email" value={email} onChange={setEmail} autoFocus help="They need a Warrant Desk account with this email." error={tried && !emailOk ? 'Enter an email address.' : undefined} />
            <SelectField label="Role" value={role} onChange={(v) => setRole(v as 'admin' | 'viewer')} options={[['viewer', `Viewer: ${ROLE_ABOUT.viewer.toLowerCase()}`], ['admin', `Admin: ${ROLE_ABOUT.admin.toLowerCase()}`]]} />
          </form>
          <ErrorNote error={add.error} />
        </Dialog>
      )}
    </Sec>
  );
}

// ---------------------------------------------------------------- usage

function Usage({ id }: { id: string }) {
  const u = useDevUsage(id);
  return (
    <Await q={u} what="Usage could not be loaded">
      {({ days, kinds }) => {
        const byDay = new Map(days.map((d) => [d.day, d]));
        const last30 = Array.from({ length: 30 }, (_, i) => {
          const day = new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10);
          return { day, ok: byDay.get(day)?.ok ?? 0, failed: byDay.get(day)?.failed ?? 0 };
        });
        const max = Math.max(1, ...last30.map((d) => d.ok));
        const total = days.reduce((s, d) => s + d.ok, 0);
        const failed = days.reduce((s, d) => s + d.failed, 0);
        const fees = days.reduce((s, d) => s + Number(d.fees), 0);
        return (
          <>
            <div className="statg">
              <Stat label="Transactions, 30 days" value={total.toLocaleString('en-GB')} foot={failed ? `${failed.toLocaleString('en-GB')} refused by Stellar` : 'None refused'} />
              <Stat label="Network fees paid for you" value={xlm(fees)} foot="Warrant Desk pays these" />
            </div>
            <Sec title="Transactions each day" sub="Paid for your users by Warrant Desk. An app can send up to 2,000 a day.">
              <div className="bars" role="img" aria-label={`Transactions over the last 30 days: ${total} in all`}>
                {last30.map((d) => <i key={d.day} className={d.ok ? '' : 'z'} style={{ height: `${(d.ok / max) * 100}%` }} title={`${d.day}: ${d.ok}`} />)}
              </div>
              <p className="fine">{last30[0].day} to {last30[29].day}</p>
            </Sec>
            <Sec title="By kind">
              {kinds.length ? <Table cols={['What', 'n:Count']} rows={kinds.map((k) => ({ key: k.fn, cells: [FN_LABEL[k.fn] ?? k.fn, k.n.toLocaleString('en-GB')] }))} /> : <p className="fine">Nothing yet.</p>}
            </Sec>
          </>
        );
      }}
    </Await>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ d, admin, owner }: { d: DevAppDetail; admin: boolean; owner: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState(d.app.name);
  const [origins, setOrigins] = useState(d.app.allowed_origins.join('\n'));
  const [closing, setClosing] = useState(false);
  const [typed, setTyped] = useState('');
  const parsed = parseOrigins(origins);
  const nameOk = name.trim().length >= 2;
  const save = useAction(async () => {
    await devApi.update(d.app.id, { name: name.trim(), allowedOrigins: parsed.list });
    await Promise.all([qc.invalidateQueries({ queryKey: ['dev-app', d.app.id] }), qc.invalidateQueries({ queryKey: ['dev-apps'] })]);
    toast('Settings saved');
  });
  const close = useAction(async () => {
    await devApi.close(d.app.id);
    await Promise.all([qc.invalidateQueries({ queryKey: ['dev-app', d.app.id] }), qc.invalidateQueries({ queryKey: ['dev-apps'] })]);
    toast('The app is closed');
    nav('/developers');
  });
  return (
    <>
      <Sec title="Settings">
        <form onSubmit={onSubmit(() => nameOk && !parsed.error && void save.run())}>
          <TextField label="Name" value={name} onChange={setName} max={80} disabled={!admin} error={!nameOk ? 'At least 2 characters.' : undefined} />
          {admin ? <OriginsField value={origins} onChange={setOrigins} error={parsed.error} /> : <KV rows={[['Allowed web addresses', d.app.allowed_origins.join(', ') || 'None']]} />}
          {admin && <Btn kind="pri" submit busy={save.busy}>Save</Btn>}
        </form>
        <ErrorNote error={save.error} />
      </Sec>
      {owner && (
        <Sec title="Close the app" sub="Its keys and webhooks stop working for good. People keep their accounts and money, and can still use them through Warrant Desk.">
          <Btn kind="dng" onClick={() => { setTyped(''); setClosing(true); }}>Close app</Btn>
        </Sec>
      )}
      {closing && (
        <Dialog title={`Close ${d.app.name}?`} onClose={() => setClosing(false)} busy={close.busy}
          footer={<><Btn onClick={() => setClosing(false)} disabled={close.busy}>Cancel</Btn><Btn kind="dng" busy={close.busy} disabled={typed.trim() !== d.app.name} onClick={() => void close.run()}>Close app</Btn></>}>
          <p>This cannot be undone. Your product stops working with Warrant Desk at once.</p>
          <TextField label={`Type ${d.app.name} to confirm`} value={typed} onChange={setTyped} autoFocus />
          <ErrorNote error={close.error} />
        </Dialog>
      )}
    </>
  );
}
