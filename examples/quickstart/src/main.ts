import { type Account, type Step, WarrantDesk, WarrantDeskError, formatUsdc } from '@warrant-desk/client';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id).value.trim();

const STEP: Record<Step, string> = {
  checking: 'Checking…',
  accepting: 'Accepting incoming money…',
  proving: 'Preparing a private proof (a few seconds)…',
  signing: 'Confirm with your passkey…',
  sending: 'Sending to Stellar…',
  done: 'Done',
};

let wd: WarrantDesk;
let account: Account | null = null;

function banner(text: string | null, error = false) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text ?? '';
  b.className = error ? 'note error' : 'note';
}

function progress(text: string | null) {
  const p = $('progress');
  p.hidden = !text;
  p.textContent = text ?? '';
}

const onStep = (s: Step) => progress(s === 'done' ? null : STEP[s]);

/** Runs an action with buttons disabled and errors shown in plain words. */
async function act(fn: () => Promise<unknown>) {
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach((b) => (b.disabled = true));
  banner(null);
  try {
    await fn();
  } catch (err) {
    banner(err instanceof WarrantDeskError ? err.message : err instanceof Error ? err.message : String(err), true);
    console.error(err);
  } finally {
    progress(null);
    buttons.forEach((b) => (b.disabled = false));
  }
}

function show(signedIn: boolean) {
  $('signed-out').hidden = signedIn;
  $('signed-in').hidden = !signedIn;
}

function li(left: string, right = '') {
  const el = document.createElement('li');
  const a = document.createElement('span');
  a.textContent = left;
  const b = document.createElement('span');
  b.className = 'muted';
  b.textContent = right;
  el.append(a, b);
  return el;
}

function fill(id: string, items: HTMLElement[], empty: string) {
  $(id).replaceChildren(...(items.length ? items : [li(empty)]));
}

async function refreshStatus() {
  if (!account) return;
  const s = await account.status();
  const dl = $('status');
  const rows: [string, string][] = [
    ['On Stellar', s.ready ? 'Yes' : 'Being created…'],
    ['Private payments', s.paymentsEnabled ? 'On' : 'Off'],
    ['Blocked', s.blocked ? 'Yes: it cannot send or receive' : 'No'],
    ['Monthly limit', s.monthlyLimit === null ? 'None' : `${formatUsdc(s.monthlyLimit)} USDC each way`],
    ['Moved in this month', `${formatUsdc(s.movedInThisMonth)} USDC`],
    ['Moved out this month', `${formatUsdc(s.movedOutThisMonth)} USDC`],
  ];
  dl.replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  $('enable').hidden = !s.ready || s.paymentsEnabled;
}

async function refreshBalance() {
  if (!account?.unlocked) {
    $('available').textContent = 'Locked';
    $('balance-detail').textContent = 'Show the balance to read it with your passkey.';
    return;
  }
  // Right after a transaction, Warrant Desk's archive is a few seconds behind
  // the chain: read again until they agree.
  let b = await account.balance();
  for (let i = 0; !b.inSync && i < 30; i++) {
    $('balance-detail').textContent = 'Catching up with the latest transaction…';
    await new Promise((r) => setTimeout(r, 2000));
    b = await account.balance();
  }
  $('available').textContent = `${formatUsdc(b.available)} USDC`;
  $('balance-detail').textContent =
    `${formatUsdc(b.incoming)} incoming · ${formatUsdc(b.public)} public USDC on the account` + (b.inSync ? '' : ' · still catching up: refresh in a minute');
  const activity = await account.activity();
  fill(
    'activity',
    activity.map((a) =>
      li(
        `${a.kind.replace('_', ' ')}${a.amount === undefined ? '' : ` ${formatUsdc(a.amount)} USDC`}${a.counterparty ? ` · ${a.counterparty.slice(0, 6)}…` : ''}`,
        new Date(a.at).toLocaleString(),
      ),
    ),
    'Nothing yet.',
  );
}

async function refreshNotices() {
  if (!account) return;
  const notices = await account.notices();
  fill('notices', notices.map((n) => li(n.type.replace('.', ': ').replace('_', ' '), new Date(n.created).toLocaleString())), 'None.');
}

async function refreshAll() {
  await Promise.all([refreshStatus(), refreshBalance(), refreshNotices()]);
}

async function signedIn(a: Account) {
  account = a;
  $('address').textContent = a.address;
  show(true);
  progress('Creating the account on Stellar…');
  await a.ready();
  progress(null);
  await refreshAll();
}

async function refreshWebhooks() {
  const res = await fetch('/server/received').catch(() => null);
  if (!res?.ok) {
    fill('webhooks', [], 'The example server is not running (pnpm server).');
    return;
  }
  const { events } = (await res.json()) as { events: { id: string; type: string; created: string; data: { account?: string } }[] };
  fill(
    'webhooks',
    events.map((e) => li(`${e.type}${e.data.account ? ` · ${e.data.account.slice(0, 6)}…` : ''}`, new Date(e.created).toLocaleTimeString())),
    'None yet. Add an endpoint in the developer console.',
  );
}

async function main() {
  const publishableKey = import.meta.env.VITE_WD_PUBLISHABLE_KEY as string | undefined;
  if (!publishableKey) {
    banner('Set VITE_WD_PUBLISHABLE_KEY in .env (copy .env.example), then restart.', true);
    return;
  }
  wd = await WarrantDesk.connect({ publishableKey, apiUrl: import.meta.env.VITE_WD_API_URL || undefined });
  $('app-name').textContent = `${wd.app.name} · ${wd.config.mode} mode`;
  $('faucet').hidden = !wd.config.faucet;

  const support = await wd.supports();
  if (!support.passkeys) banner('This browser cannot use passkeys, so it cannot hold an account.', true);
  else if (support.prf === false) banner('This browser’s passkeys cannot open a private balance. Try a recent Chrome, Safari or Edge.', true);

  show(false);

  $('create').onclick = () => act(async () => signedIn(await wd.createAccount({ name: input('name') || undefined })));
  $('signin').onclick = () => act(async () => signedIn(await wd.signIn()));
  $('signout').onclick = () => {
    account?.lock();
    account = null;
    wd.forget();
    show(false);
  };
  $('copy').onclick = () => account && navigator.clipboard.writeText(account.address);
  $('unlock').onclick = () => act(async () => {
    await account!.unlock();
    await refreshBalance();
  });
  $('enable').onclick = () => act(async () => {
    await account!.enablePayments(onStep);
    await refreshAll();
  });
  $('faucet').onclick = () => act(async () => {
    progress('Asking for test USDC…');
    const r = await account!.faucet();
    banner(`${formatUsdc(r.amount)} test USDC arrived as public USDC. Make it private next.`);
    await refreshAll();
  });
  $('move-in').onclick = () => act(async () => {
    const { moved } = await account!.moveIn(undefined, onStep);
    banner(moved === 0n ? 'There is no public USDC to move in.' : `${formatUsdc(moved)} USDC is now private.`);
    await refreshAll();
  });
  $('accept').onclick = () => act(async () => {
    const tx = await account!.acceptIncoming(onStep);
    banner(tx ? 'Incoming money accepted.' : 'Nothing incoming.');
    await refreshAll();
  });
  $('pay').onclick = () => act(async () => {
    await account!.pay(input('pay-to'), input('pay-amount'), onStep);
    banner('Paid. Only you, the recipient and (under a warrant) an authority can read the amount.');
    await refreshAll();
  });
  $('withdraw').onclick = () => act(async () => {
    await account!.withdraw(input('wd-to'), input('wd-amount'), onStep);
    banner('Withdrawn.');
    await refreshAll();
  });

  await refreshWebhooks();
  setInterval(refreshWebhooks, 4000);

  if (wd.remembered()) banner('Welcome back. Sign in with your passkey.');
}

main().catch((err) => banner(err instanceof Error ? err.message : String(err), true));
