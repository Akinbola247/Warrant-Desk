/** The frames pages sit in: the signed-in app, the public site, and sign-in. */
import { Fragment, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, chain, signOut } from '../lib/client';
import { lock } from '../lib/wallet-lock';
import { useReadyForDocuments, useShareInBackground } from '../lib/documents';
import { ReceiveSetupBanner } from './documents';
import { useMe, useNotices, useWarrants } from '../lib/queries';
import { KIND_LABEL, type NavItem, PUBLIC_NAV, type Workspace, homeOf, navFor, noticePath, useAttention, useWorkspace, waitingIn } from '../lib/workspace';
import { ago } from '../lib/format';
import { useExplain } from './explain';
import { TourHost } from './help';
import { BrandMark, Btn, Dialog, Empty, Failed, Icon, type IconName, Loading, Row, Rows, Tag, TextField, usePopover } from './kit';

const roleIn = (role: string) => `${/^[aeiou]/.test(role) ? 'an' : 'a'} ${role}`;

/** Signs out everywhere in this browser: the session, the keys in memory and everything cached. */
export function useSignOut() {
  const nav = useNavigate();
  const qc = useQueryClient();
  return async (to = '/signin') => {
    await signOut().catch(() => undefined);
    lock();
    qc.clear();
    nav(to);
  };
}

// ---------------------------------------------------------------- the signed-in app

function NavLinks({ items, bar }: { items: NavItem[]; bar?: boolean }) {
  return items.map((i, n) => (
    <Fragment key={i.to}>
      {!bar && i.sep && n > 0 && <hr className="nsep" />}
      <NavLink to={i.to} end={i.end} data-tour={bar ? undefined : `nav-${i.to.split('/').length === 3 && i.to.startsWith('/org/') ? 'organization' : i.to.split('/').pop()}`}>
        <Icon name={i.icon} size={20} />
        <span>{i.label}</span>
        {i.badge ? <i aria-label={`${i.badge} waiting`}>{i.badge}</i> : null}
      </NavLink>
    </Fragment>
  ));
}

/** Switch between the person and each organization they belong to. */
function Switcher({ ws, badges }: { ws: Workspace; badges: Record<string, number> }) {
  const me = useMe().data!;
  const pop = usePopover();
  const item = (w: Workspace, name: string, about: string, waiting: number) => {
    const on = w.kind === 'personal' ? ws.kind === 'personal' : w.org.id === ws.org?.id;
    return (
      <Link key={name + about} role="menuitem" to={homeOf(w)} onClick={() => pop.setOpen(false)}>
        <b>{name}</b><small>{about}</small>
        {on ? <Icon name="check" size={16} /> : waiting ? <i className="cnt" aria-label={`${waiting} waiting`}>{waiting}</i> : null}
      </Link>
    );
  };
  return (
    <div className="wsw" ref={pop.ref}>
      <button type="button" className="ws" data-tour="ws" aria-haspopup="menu" aria-expanded={pop.open} aria-label="Switch workspace" onClick={() => pop.setOpen(!pop.open)}>
        <span className="av">{ws.kind === 'personal' ? me.user.name[0]?.toUpperCase() : <Icon name="org" size={16} />}</span>
        <span>
          <b>{ws.kind === 'personal' ? 'Personal' : ws.org.legal_name}</b>
          <small>{ws.kind === 'personal' ? me.user.name : `${KIND_LABEL[ws.kind]}. You are ${roleIn(ws.org.role)}`}</small>
        </span>
        <Icon name="down" size={14} />
      </button>
      {pop.open && (
        <div className="dd" role="menu">
          {item({ kind: 'personal' }, 'Personal', 'Your own account', badges.notices ?? 0)}
          {me.organizations.map((o) => item({ kind: o.kind, org: o }, o.legal_name, KIND_LABEL[o.kind], waitingIn(badges, o)))}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const me = useMe().data!;
  const pop = usePopover();
  const leave = useSignOut();
  return (
    <div className="um" ref={pop.ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="people" size={20} /><span>{me.user.name}</span></button>
      {pop.open && (
        <div className="dd up" role="menu">
          <p>{me.user.email}</p>
          <Link role="menuitem" to="/security" onClick={() => pop.setOpen(false)}><b>Passkeys</b></Link>
          <button type="button" role="menuitem" onClick={() => leave()}><b>Sign out</b></button>
        </div>
      )}
    </div>
  );
}

function Notifications() {
  const me = useMe().data!;
  const notices = useNotices();
  const qc = useQueryClient();
  const nav = useNavigate();
  const pop = usePopover();
  const list = notices.data?.notifications ?? [];
  const unread = list.filter((n) => !n.read_at).length;
  const open = async (n: (typeof list)[number]) => {
    pop.setOpen(false);
    nav(noticePath(n, me));
    if (n.read_at) return;
    await api(`/me/notifications/${n.id}/read`, {}).catch(() => undefined);
    qc.invalidateQueries({ queryKey: ['notices'] });
  };
  return (
    <div className="bellw" ref={pop.ref}>
      <button type="button" className="icb" aria-label={`Notifications, ${unread} new`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="bell" size={20} />{unread > 0 && <i />}</button>
      {pop.open && (
        <div className="dd right news" role="menu">
          <h3>Notifications</h3>
          {list.slice(0, 12).map((n) => (
            <button key={n.id} type="button" role="menuitem" className={n.read_at ? '' : 'new'} onClick={() => open(n)}><b>{n.title}</b><small>{ago(n.created_at)}</small></button>
          ))}
          {!list.length && <p>{notices.isError ? 'These could not be loaded. Try again in a moment.' : 'Nothing yet. Payments, requests and decisions that concern you will appear here and by email.'}</p>}
        </div>
      )}
    </div>
  );
}

interface Found { key: string; title: string; about: string; icon: IconName; to: string }

/** Finds any page, action or warrant. Also opens with ⌘K or Ctrl K. */
function Find({ onClose }: { onClose: () => void }) {
  const me = useMe().data!;
  const warrants = useWarrants();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const all = useMemo(() => {
    const spaces: Workspace[] = [{ kind: 'personal' }, ...me.organizations.map((o) => ({ kind: o.kind, org: o }) as Workspace)];
    const out: Found[] = [];
    for (const ws of spaces) {
      const name = ws.kind === 'personal' ? 'Personal' : ws.org.legal_name;
      const add = (title: string, icon: IconName, to: string) => out.push({ key: `${to}:${title}`, title, about: name, icon, to });
      if (ws.kind === 'authority') add('File a warrant', 'plus', `/org/${ws.org.id}/warrants/new`);
      if (ws.kind === 'operator') add('Add an organization', 'plus', `/operator/${ws.org.id}/organizations?new=1`);
      for (const i of navFor(ws)) add(i.label, i.icon, i.to);
      if (chain.network === 'testnet' && ws.kind === 'personal') add('Get test USDC', 'plus', '/faucet');
      if (chain.network === 'testnet' && ws.kind === 'business') add('Get test USDC', 'plus', `/org/${ws.org.id}/faucet`);
    }
    out.push({ key: '/docs', title: 'Guide', about: 'How to use Warrant Desk', icon: 'help', to: '/docs' });
    out.push({ key: '/developers/docs', title: 'Developer documentation', about: 'SDKs, API and webhooks', icon: 'code', to: '/developers/docs' });
    for (const i of PUBLIC_NAV) out.push({ key: i.to, title: i.label, about: 'Public record', icon: 'globe', to: i.to });
    for (const w of warrants.data?.warrants ?? []) out.push({ key: `w${w.id}`, title: `Warrant #${w.id}`, about: [w.requesterName ?? 'Authority', w.reference].filter(Boolean).join(', '), icon: 'doc', to: `/public/warrants/${w.id}` });
    return out;
  }, [me, warrants.data]);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((c) => terms.every((t) => `${c.title} ${c.about}`.toLowerCase().includes(t))).slice(0, 20);
  const go = (to: string) => {
    onClose();
    nav(to);
  };
  return (
    <Dialog title="Find" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <form onSubmit={(e) => { e.preventDefault(); if (shown[0]) go(shown[0].to); }}>
        <TextField label="Page, warrant number or reference" value={q} onChange={setQ} mode="search" autoFocus />
      </form>
      {shown.length ? <Rows>{shown.map((c) => <Row key={c.key} icon={c.icon} title={c.title} onClick={() => go(c.to)}>{c.about}</Row>)}</Rows> : <p>Nothing matches.</p>}
    </Dialog>
  );
}

/** Tells a screen reader, and the browser tab, that a new page opened. */
function usePageOpened(scroller: React.RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    scroller.current?.scrollTo(0, 0);
    const name = () => {
      const h1 = document.querySelector('main h1');
      document.title = h1?.textContent ? `${h1.textContent} · Warrant Desk` : 'Warrant Desk';
      return h1 as HTMLElement | null;
    };
    name();
    // The heading may arrive with the data.
    const t = setTimeout(() => {
      const h1 = name();
      if (!first.current && (document.activeElement === document.body || document.activeElement?.closest('nav'))) h1?.focus({ preventScroll: true });
      first.current = false;
    }, 400);
    const t2 = setTimeout(name, 2500);
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
    };
  }, [pathname, scroller]);
}

/** The signed-in application: one workspace at a time. */
export function AppShell() {
  const me = useMe();
  const loc = useLocation();
  const ws = useWorkspace();
  const { badges } = useAttention();
  const { openHelp } = useExplain();
  const [find, setFind] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const isPublic = loc.pathname.startsWith('/public');
  usePageOpened(scroller);
  useReadyForDocuments(me.data);
  useShareInBackground(me.data);
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    if (!drawer) return;
    side.current?.querySelector<HTMLElement>('.sbt .mob')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawer(false);
      menu.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setFind((f) => !f);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (me.isError && !me.data) return <main className="nf"><Failed what="Warrant Desk could not be reached" retry={() => me.refetch()} /></main>;
  if (me.isLoading) return <main className="nf"><Loading lines={5} /></main>;
  if (!me.data) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  const items = navFor(ws, badges);
  const name = ws.kind === 'personal' ? 'Personal' : ws.org.legal_name;
  const atHome = loc.pathname === homeOf(ws);

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to the page</a>
      <aside ref={side} id="menu" className={`sidebar${drawer ? ' open' : ''}`} aria-label="Main">
        <div className="sbt">
          <Link className="brand" to={homeOf(ws)} aria-label="Warrant Desk, home"><BrandMark /><b>Warrant Desk</b></Link>
          <button type="button" className="icb mob" aria-label="Close menu" onClick={() => setDrawer(false)}><Icon name="x" size={22} /></button>
        </div>
        <Switcher ws={ws} badges={badges} />
        <nav aria-label="Pages"><NavLinks items={items} /></nav>
        <div className="sb">
          <Link to="/public/log" data-tour="nav-public" aria-current={isPublic ? 'page' : undefined}><Icon name="globe" size={20} /><span>Public record</span></Link>
          <button type="button" data-tour="help" onClick={() => { setDrawer(false); openHelp(); }}><Icon name="help" size={20} /><span>Help</span></button>
          <UserMenu />
        </div>
      </aside>
      {drawer && <button type="button" className="scrim" aria-label="Close menu" tabIndex={-1} onClick={() => setDrawer(false)} />}
      <div className="col">
        <div className="topbar">
          <button type="button" ref={menu} className="icb mob" data-tour="menu" aria-label="Menu" aria-controls="menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Icon name="menu" size={22} /></button>
          <span className="tw-l mob">{name}</span>
          <button type="button" className="find" aria-label="Find a page or warrant" onClick={() => setFind(true)}><Icon name="search" size={17} /><span>Find a page or warrant</span></button>
          {chain.network === 'testnet' && <span className="netw"><Tag>Test network</Tag></span>}
          <Notifications />
        </div>
        <div className="scroll" ref={scroller}>
          <main className="page" id="main">
            {atHome && <TourHost key={ws.kind} />}
            {isPublic && <PublicTabs />}
            {!isPublic && <ReceiveSetupBanner />}
            <Suspense fallback={<Loading lines={6} big />}><Outlet /></Suspense>
          </main>
        </div>
        <nav className="tabbar" aria-label="Main pages"><NavLinks items={items.slice(0, 4)} bar /></nav>
      </div>
      {find && <Find onClose={() => setFind(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- the public site

const JUMPS: [string, string][] = [['how', 'How it works'], ['sees', 'Who sees what'], ['does', 'What you can do'], ['faq', 'Questions']];

interface MenuLink { to: string; label: string; about: string; icon: IconName }
const DEV_MENU: MenuLink[] = [
  { to: '/developers/docs', label: 'Documentation', about: 'Add private USDC payments to your own product', icon: 'doc' },
  { to: '/developers/docs#quickstart', label: 'Quickstart', about: 'An account, a balance and a payment in a few lines', icon: 'code' },
  { to: '/developers', label: 'Your apps', about: 'Keys, webhooks, accounts and usage', icon: 'key' },
];
const PUB_MENU: MenuLink[] = PUBLIC_NAV.map((i) => ({ to: i.to, label: i.label, about: i.about ?? '', icon: i.icon }));

/** One heading of the site header that opens a short menu of pages. */
function HeadMenu({ label, here, items, wide }: { label: string; here: boolean; items: MenuLink[]; wide?: boolean }) {
  const { pathname } = useLocation();
  const { open, setOpen, ref } = usePopover();
  useEffect(() => setOpen(false), [pathname, setOpen]);
  return (
    <div className="hm" ref={ref}>
      <button type="button" className="plnk" aria-expanded={open} aria-current={here ? 'page' : undefined} onClick={() => setOpen(!open)}>
        {label}<Icon name="down" size={16} />
      </button>
      {open && (
        <div className={`dd hmp${wide ? ' wide' : ''}`}>
          {items.map((i) => (
            <Link key={i.to} to={i.to} aria-current={pathname === i.to ? 'page' : undefined} onClick={() => setOpen(false)}>
              <Icon name={i.icon} size={18} /><b>{i.label}</b><small>{i.about}</small>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function SiteHeader({ landing }: { landing?: boolean }) {
  const me = useMe().data;
  const { pathname } = useLocation();
  const { open, setOpen, ref } = usePopover<HTMLElement>();
  useEffect(() => setOpen(false), [pathname, setOpen]);
  const at = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  const acts = (sm: boolean) => (me
    ? <Btn sm={sm} kind="pri" to="/home">Open your account</Btn>
    : <><Btn sm={sm} to="/signin">Sign in</Btn><Btn sm={sm} kind="pri" to="/signup">Create account</Btn></>);
  const sheetLink = (i: MenuLink) => (
    <Link key={i.to} to={i.to} aria-current={pathname === i.to ? 'page' : undefined} onClick={() => setOpen(false)}>
      <Icon name={i.icon} size={18} /><b>{i.label}</b><small>{i.about}</small>
    </Link>
  );
  return (
    <header className="ptop" ref={ref}>
      <Link className="brand" to="/" aria-label="Warrant Desk, start page"><BrandMark /><b>Warrant Desk</b></Link>
      <nav className="pwide" aria-label="Site">
        <div className="plinks">
          <Link className="plnk" to="/docs" aria-current={at('/docs') ? 'page' : undefined}>Guide</Link>
          <HeadMenu label="Developers" here={at('/developers')} items={DEV_MENU} />
          <HeadMenu label="Public record" here={at('/public')} items={PUB_MENU} wide />
        </div>
        <div className="pacts">{acts(true)}</div>
      </nav>
      <button type="button" className="icb pham" aria-label={open ? 'Close menu' : 'Menu'} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'x' : 'menu'} size={24} /></button>
      {open && (
        <nav className="psheet dd" aria-label="Site">
          {landing && (
            <section>
              <h2>On this page</h2>
              <div className="jumps">{JUMPS.map(([k, l]) => <a key={k} href={`#${k}`} onClick={() => setOpen(false)}>{l}</a>)}</div>
            </section>
          )}
          <section>
            <h2>Learn</h2>
            {sheetLink({ to: '/docs', label: 'Guide', about: 'How accounts, warrants and custodians work', icon: 'help' })}
            {DEV_MENU.filter((i) => i.to !== '/developers/docs#quickstart').map(sheetLink)}
          </section>
          <section>
            <h2>Public record</h2>
            <div className="two-up">{PUB_MENU.map(sheetLink)}</div>
          </section>
          <div className="acts">{acts(false)}</div>
        </nav>
      )}
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="foot">
      <BrandMark size={20} /><span>Warrant Desk</span>
      <Link className="lnk" to="/docs">Guide</Link>
      <Link className="lnk" to="/developers/docs">Developers</Link>
      <Link className="lnk" to="/public/rules">Rules by country</Link>
      <Link className="lnk" to="/public/council">The custodians</Link>
      <Link className="lnk" to="/public/log">Public record</Link>
      <a className="lnk" href={`https://stellar.expert/explorer/${chain.network === 'testnet' ? 'testnet' : 'public'}/contract/${chain.contracts.registry}`} target="_blank" rel="noreferrer">Check it on Stellar</a>
    </footer>
  );
}

/** The six public lists. On a phone they fold into one button. */
function PublicTabs() {
  const { pathname } = useLocation();
  const pop = usePopover();
  const cur = PUBLIC_NAV.find((i) => pathname.startsWith(i.to)) ?? PUBLIC_NAV[0];
  return (
    <div className="pubn" ref={pop.ref}>
      <button type="button" className="pubm" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name={pop.open ? 'x' : 'menu'} size={20} /><span><small>Public record</small><b>{cur.label}</b></span></button>
      <nav className={`subnav dd${pop.open ? ' open' : ''}`} aria-label="Public record">
        {PUBLIC_NAV.map((i) => <Link key={i.to} to={i.to} aria-current={i === cur ? 'page' : undefined} onClick={() => pop.setOpen(false)}>{i.label}</Link>)}
      </nav>
    </div>
  );
}

/** Public pages: readable by anyone, inside the app for people who are signed in. */
export function PublicShell() {
  const me = useMe();
  const doc = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  usePageOpened(doc);
  useEffect(() => {
    // Newer browsers return a promise here; an effect must not.
    void window.scrollTo(0, 0);
  }, [pathname]);
  if (me.isLoading) return <><SiteHeader /><main className="page pubp"><Loading lines={6} big /></main></>;
  if (me.data) return <AppShell />;
  return (
    <div className="site">
      <SiteHeader />
      <main className="page pubp" id="main" ref={doc}>
        <PublicTabs />
        <Suspense fallback={<Loading lines={6} big />}><Outlet /></Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}

// ---------------------------------------------------------------- signing in

const PLAIN: [IconName, string, string][] = [
  ['lock', 'Amounts are private', `Balances and payment amounts are encrypted. The addresses of both sides are public. The proofs are not yet zero-knowledge.${chain.network === 'testnet' ? ' The money here is testnet USDC.' : ''}`],
  ['scale', 'Access needs approval', 'An approved authority must file a warrant, and two of three custodians must agree. On the hosted site the team runs the three custodian nodes.'],
  ['log', 'Every request is on record', 'Each warrant, vote and refusal is published for anyone to read.'],
];

/** The frame of the sign-in, sign-up and invitation pages. */
export function AuthFrame({ aside, children }: { aside: string; children: ReactNode }) {
  useEffect(() => {
    document.title = 'Warrant Desk';
  }, []);
  return (
    <div className="site">
      <SiteHeader />
      <div className="auth">
        <main className="auth-m" id="main"><div>{children}</div></main>
        <aside className="auth-a"><div>
          <h2>{aside}</h2>
          <ul className="plain">{PLAIN.map(([icon, t, d]) => <li key={t}><Icon name={icon} size={20} /><div><b>{t}</b><span>{d}</span></div></li>)}</ul>
        </div></aside>
      </div>
    </div>
  );
}

export function NotFound() {
  const me = useMe().data;
  return (
    <div className="site">
      <SiteHeader />
      <main className="nf" id="main">
        <Empty icon="compass" title="We can’t find that page" action={<><Btn kind="pri" to={me ? '/home' : '/'}>{me ? 'Go to Home' : 'Go to the start page'}</Btn><Btn to="/public/log">Open the public record</Btn></>}>
          The link may be old, or cut short when it was copied. Your account is not affected.
        </Empty>
      </main>
    </div>
  );
}
