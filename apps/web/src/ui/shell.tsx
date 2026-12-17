import { type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, chain, signOut } from '../lib/client';
import { lock } from '../lib/wallet';
import { useCouncil, useMe, useNotices, useWarrants } from '../lib/queries';
import { KIND_LABEL, type NavItem, PUBLIC_NAV, type Workspace, homeOf, navFor, useAttention, useWorkspace } from '../lib/workspace';
import { ago } from '../lib/format';
import { BrandMark, Icon, Loading, usePopover } from './kit';
import { ActivatePrompt } from './ActivatePrompt';

const initials = (s: string) => s.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '·';

export function WsMark({ ws, name, size }: { ws: Workspace['kind']; name: string; size?: 'sm' }) {
  return <span className={`ws-mark ${ws} ${size ?? ''}`} aria-hidden>{initials(name)}</span>;
}

function Brand({ dark }: { dark?: boolean }) {
  return (
    <Link to="/" className="brand" aria-label="Warrant Desk home" style={dark ? { color: '#fff' } : undefined}>
      <BrandMark size={24} />
      Warrant Desk
    </Link>
  );
}

function SideLink({ item }: { item: NavItem }) {
  return (
    <NavLink to={item.to} end={item.end} className={({ isActive }) => `side-link${isActive ? ' active' : ''}`}>
      <Icon name={item.icon} size={16} />
      <span className="grow ellipsis">{item.label}</span>
      {item.badge ? <span className="count warn">{item.badge}</span> : null}
    </NavLink>
  );
}

/** Switch between the person and each organization they belong to. */
function WorkspaceSwitcher({ ws, badges }: { ws: Workspace; badges: Record<string, number> }) {
  const me = useMe().data!;
  const pop = usePopover();
  const nav = useNavigate();
  const name = ws.kind === 'personal' ? me.user.name : ws.org.legal_name;
  const orgBadge = (id: string, kind: string) => (kind === 'operator' ? badges.operator ?? 0 : (badges[`review:${id}`] ?? 0) + (badges[`council:${id}`] ?? 0) + (badges[`collect:${id}`] ?? 0));
  const groups = (['operator', 'authority', 'custodian', 'business'] as const)
    .map((k) => [k, me.organizations.filter((o) => o.kind === k)] as const)
    .filter(([, list]) => list.length);
  const go = (w: Workspace) => {
    pop.setOpen(false);
    nav(homeOf(w));
  };
  return (
    <div className="pop" ref={pop.ref}>
      <button type="button" className="ws-btn" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <WsMark ws={ws.kind} name={name} />
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="ws-name ellipsis">{name}</span>
          <span className="ws-kind">{ws.kind === 'personal' ? 'Personal' : `${KIND_LABEL[ws.kind]} · ${ws.org.role}`}</span>
        </span>
        <Icon name="updown" size={15} />
      </button>
      {pop.open && (
        <div className="menu down" role="menu">
          <div className="menu-label">You</div>
          <button type="button" role="menuitem" className={`menu-item ${ws.kind === 'personal' ? 'on' : ''}`} onClick={() => go({ kind: 'personal' })}>
            <WsMark ws="personal" name={me.user.name} size="sm" />
            <span className="grow ellipsis">{me.user.name}</span>
            {ws.kind === 'personal' ? <Icon name="check" size={14} /> : badges.notices ? <span className="count warn">{badges.notices}</span> : null}
          </button>
          {groups.map(([k, list]) => (
            <div key={k} className="stack-xs" style={{ gap: 1 }}>
              <div className="menu-label">{k === 'authority' && list.length > 1 ? 'Authorities' : `${KIND_LABEL[k]}${list.length > 1 ? 's' : ''}`}</div>
              {list.map((o) => (
                <button key={o.id} type="button" role="menuitem" className={`menu-item ${ws.org?.id === o.id ? 'on' : ''}`} onClick={() => go({ kind: o.kind, org: o })}>
                  <WsMark ws={o.kind} name={o.legal_name} size="sm" />
                  <span className="grow ellipsis">{o.legal_name}</span>
                  {ws.org?.id === o.id ? <Icon name="check" size={14} /> : orgBadge(o.id, o.kind) ? <span className="count warn">{orgBadge(o.id, o.kind)}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const me = useMe().data!;
  const pop = usePopover();
  const nav = useNavigate();
  const qc = useQueryClient();
  const leave = async () => {
    await signOut().catch(() => undefined);
    lock();
    qc.clear();
    nav('/signin');
  };
  return (
    <div className="pop" ref={pop.ref}>
      <button type="button" className="ws-btn" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <span className="avatar sm">{initials(me.user.name)}</span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="ws-name ellipsis" style={{ fontWeight: 500 }}>{me.user.name}</span>
          <span className="ws-kind ellipsis">{me.user.email}</span>
        </span>
        <Icon name="updown" size={15} />
      </button>
      {pop.open && (
        <div className="menu up" role="menu">
          <Link role="menuitem" className="menu-item" to="/security" onClick={() => pop.setOpen(false)}><Icon name="fingerprint" size={16} />Passkeys and accounts</Link>
          <Link role="menuitem" className="menu-item" to="/verify" onClick={() => pop.setOpen(false)}><Icon name="scan" size={16} />Identity verification</Link>
          <a role="menuitem" className="menu-item" href={`https://stellar.expert/explorer/testnet/contract/${chain.contracts.registry}`} target="_blank" rel="noreferrer"><Icon name="external" size={16} />Registry on stellar.expert</a>
          <hr />
          <button type="button" role="menuitem" className="menu-item" onClick={leave}><Icon name="logout" size={16} />Sign out</button>
        </div>
      )}
    </div>
  );
}

/** Where you are: the workspace, the page, and the record open in it. */
function useCrumbs(ws: Workspace): { to?: string; label: string }[] {
  const { pathname } = useLocation();
  if (pathname.startsWith('/public')) {
    const out: { to?: string; label: string }[] = [{ to: '/public/log', label: 'Public record' }];
    const w = /^\/public\/warrants\/(\d+)/.exec(pathname);
    if (w) return [...out, { to: '/public/log', label: 'Transparency log' }, { label: `Warrant #${w[1]}` }];
    const p = PUBLIC_NAV.find((i) => pathname.startsWith(i.to));
    return p ? [...out, { to: p.to, label: p.label }] : out;
  }
  const out: { to?: string; label: string }[] = [{ to: homeOf(ws), label: ws.kind === 'personal' ? 'Personal' : ws.org.legal_name }];
  const match = [...navFor(ws)].sort((a, b) => b.to.length - a.to.length).find((i) => pathname === i.to || (!i.end && pathname.startsWith(`${i.to}/`)) || (i.end && pathname.startsWith(`${i.to}/`) && i.label === 'Warrants'));
  if (match) out.push({ to: match.to, label: match.label });
  const id = /\/(warrants|review)\/(\d+)$/.exec(pathname);
  if (id) out.push({ label: `Warrant #${id[2]}` });
  if (/\/warrants\/new$/.test(pathname)) out.push({ label: 'File a warrant' });
  return out;
}

interface Command { id: string; label: string; hint?: string; icon: string; to: string; group: string }

/** ⌘K: jump to any page, workspace action or warrant. */
function CommandPalette({ onClose }: { onClose: () => void }) {
  const me = useMe().data!;
  const warrants = useWarrants();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [hl, setHl] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const commands = useMemo(() => {
    const out: Command[] = [];
    const spaces: Workspace[] = [{ kind: 'personal' }, ...me.organizations.map((o) => ({ kind: o.kind, org: o }) as Workspace)];
    for (const ws of spaces) {
      const wsName = ws.kind === 'personal' ? 'Personal' : ws.org.legal_name;
      if (ws.kind === 'authority') out.push({ id: `new:${ws.org.id}`, label: 'File a warrant', hint: wsName, icon: 'plus', to: `/org/${ws.org.id}/warrants/new`, group: 'Actions' });
      if (ws.kind === 'operator') out.push({ id: `onboard:${ws.org.id}`, label: 'Onboard an organization', hint: wsName, icon: 'plus', to: `/operator/${ws.org.id}/organizations?new=1`, group: 'Actions' });
    }
    for (const ws of spaces) {
      const wsName = ws.kind === 'personal' ? 'Personal' : ws.org.legal_name;
      for (const i of navFor(ws)) out.push({ id: `${wsName}:${i.to}`, label: i.label, hint: wsName, icon: i.icon, to: i.to, group: 'Pages' });
    }
    for (const i of PUBLIC_NAV) out.push({ id: i.to, label: i.label, hint: 'Public record', icon: i.icon, to: i.to, group: 'Public record' });
    for (const w of warrants.data?.warrants ?? []) out.push({ id: `w${w.id}`, label: `Warrant #${w.id}`, hint: `${w.requesterName ?? 'Authority'} · ${w.reference}`, icon: 'doc', to: `/public/warrants/${w.id}`, group: 'Warrants' });
    return out;
  }, [me, warrants.data]);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = commands.filter((c) => terms.every((t) => `${c.label} ${c.hint ?? ''} ${c.group}`.toLowerCase().includes(t))).slice(0, 50);
  useEffect(() => setHl(0), [q]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    document.querySelector('.cmdk .menu-item.hl')?.scrollIntoView({ block: 'nearest' });
  }, [hl]);
  const pick = (c?: Command) => {
    if (!c) return;
    onClose();
    nav(c.to);
  };
  let lastGroup = '';
  return createPortal(
    <div className="dialog-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog cmdk" role="dialog" aria-modal="true" aria-label="Search">
        <div className="cmdk-in">
          <Icon name="search" size={17} />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search pages, workspaces and warrants…"
            aria-label="Search"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHl((h) => Math.min(h + 1, shown.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHl((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter') pick(shown[hl]);
              if (e.key === 'Escape') onClose();
            }}
          />
          <span className="kbd">esc</span>
        </div>
        <div className="cmdk-list" role="listbox">
          {!shown.length && <div className="empty"><p>Nothing matches “{q}”.</p></div>}
          {shown.map((c, i) => {
            const head = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {head && <div className="menu-label">{head}</div>}
                <button type="button" role="option" aria-selected={i === hl} className={`menu-item ${i === hl ? 'hl' : ''}`} onMouseEnter={() => setHl(i)} onClick={() => pick(c)}>
                  <Icon name={c.icon} size={16} />
                  <span className="ellipsis">{c.label}</span>
                  {c.hint && <span className="meta ellipsis" style={{ maxWidth: 280 }}>{c.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="cmdk-foot">
          <span><span className="kbd">↑</span><span className="kbd">↓</span> move</span>
          <span><span className="kbd">↵</span> open</span>
          <span><span className="kbd">esc</span> close</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Notifications() {
  const notices = useNotices();
  const qc = useQueryClient();
  const pop = usePopover();
  const list = notices.data?.notifications ?? [];
  const unread = list.filter((n) => !n.read_at).length;
  const read = async (id: string) => {
    await api(`/me/notifications/${id}/read`, {}).catch(() => undefined);
    qc.invalidateQueries({ queryKey: ['notices'] });
  };
  return (
    <div className="pop" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Notices${unread ? `, ${unread} unread` : ''}`} aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="count warn">{unread}</span>}
      </button>
      {pop.open && (
        <div className="menu down-r" role="dialog" aria-label="Notices">
          <div className="between" style={{ padding: '12px 14px', borderBottom: '1px solid var(--line)' }}>
            <b>Notices</b>
            <Link to="/access" className="small" onClick={() => pop.setOpen(false)}>Access to my records</Link>
          </div>
          {!list.length ? (
            <div className="empty" style={{ padding: 28 }}><p>No notices. If an authority asks for your records, you are told here and by email.</p></div>
          ) : (
            <div style={{ maxHeight: 380, overflowY: 'auto' }}>
              {list.slice(0, 8).map((n) => (
                <button key={n.id} type="button" className="menu-item" style={{ alignItems: 'flex-start', borderRadius: 0, padding: '12px 14px', borderBottom: '1px solid var(--line)' }} onClick={() => !n.read_at && read(n.id)}>
                  <span className="dot" style={{ marginTop: 7, color: n.read_at ? 'transparent' : '#f79009' }} />
                  <span className="stack-xs grow" style={{ minWidth: 0 }}>
                    <span style={{ color: 'var(--text)', fontWeight: n.read_at ? 500 : 600 }}>{n.title}</span>
                    <span className="small muted" style={{ fontWeight: 400, whiteSpace: 'normal' }}>{n.body.length > 140 ? `${n.body.slice(0, 140)}…` : n.body}</span>
                    <span className="xs faint" style={{ fontWeight: 400 }}>{ago(n.created_at)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function NetworkStatus() {
  const council = useCouncil();
  const phase = council.data?.phase;
  const label = !phase ? 'Connecting' : phase === 'active' ? 'Council active' : phase === 'forming' ? 'Council forming' : 'Refreshing shares';
  return (
    <Link to="/public/council" className="net" aria-label={`${label} · Stellar ${chain.network}`} title={`Stellar ${chain.network} · registry ${chain.contracts.registry}`}>
      <span className={`dot ${phase === 'active' ? 'live' : 'forming'}`} />
      <span className="label">{label}</span>
      <span className="faint label">{chain.network === 'testnet' ? 'Testnet' : chain.network}</span>
    </Link>
  );
}

/** The signed-in application: one workspace at a time. */
export function AppShell() {
  const me = useMe();
  const loc = useLocation();
  const ws = useWorkspace();
  const { badges } = useAttention();
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuOpen = useRef<HTMLButtonElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);
  const crumbs = useCrumbs(ws);
  const title = crumbs[crumbs.length - 1]?.label;
  useEffect(() => setMenu(false), [loc.pathname]);
  function closeMenu() {
    setMenu(false);
    menuOpen.current?.focus();
  }
  useEffect(() => {
    if (!menu) return;
    const frame = requestAnimationFrame(() => menuClose.current?.focus({ preventScroll: true }));
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeMenu();
    };
    window.addEventListener('keydown', onEscape);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onEscape);
    };
  }, [menu]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    document.title = title ? `${title} · Warrant Desk` : 'Warrant Desk';
  }, [title]);

  if (me.isLoading) return <Loading what="Opening Warrant Desk" />;
  if (!me.data) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  const items = navFor(ws, badges);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

  return (
    <div className="app">
      {menu && <button type="button" className="scrim" aria-label="Dismiss navigation" tabIndex={-1} onClick={closeMenu} />}
      <aside id="workspace-navigation" className={`side${menu ? ' open' : ''}`} aria-label="Workspace">
        <div className="side-top">
          <div className="desk-brand">
            <BrandMark size={23} /><span>Warrant Desk</span>
            <button type="button" ref={menuClose} className="icon-btn mobile-only" aria-label="Close menu" onClick={closeMenu}><Icon name="x" size={18} /></button>
          </div>
          <WorkspaceSwitcher ws={ws} badges={badges} />
        </div>
        <nav className="side-scroll" aria-label="Workspace navigation">
          <div className="side-group">
            {ws.kind === 'authority' && (
              <Link to={`/org/${ws.org.id}/warrants/new`} className="btn pri sm side-cta"><Icon name="plus" size={15} />File a warrant</Link>
            )}
            {items.map((i) => <SideLink key={i.to} item={i} />)}
          </div>
          <div className="side-group">
            <div className="side-title">Public record</div>
            {ws.kind === 'personal' && <p className="side-note">Anyone can read these. They are not tasks for you.</p>}
            {PUBLIC_NAV.map((i) => <SideLink key={i.to} item={i} />)}
          </div>
        </nav>
        <div className="side-foot"><UserMenu /></div>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <div className="topbar-in">
            <button type="button" ref={menuOpen} className="icon-btn mobile-only" aria-label="Open menu" aria-controls="workspace-navigation" aria-expanded={menu} onClick={() => setMenu(true)}><Icon name="menu" size={18} /></button>
            <nav className="crumbs" aria-label="Breadcrumb">
              {crumbs.map((c, i) => (
                <span key={i} className="row-s" style={{ flexWrap: 'nowrap', gap: 6, minWidth: 0 }}>
                  {i > 0 && <span className="sep">/</span>}
                  {i === crumbs.length - 1 || !c.to ? <b className="ellipsis">{c.label}</b> : <Link to={c.to} className="ellipsis">{c.label}</Link>}
                </span>
              ))}
            </nav>
            <div className="top-actions">
              <button type="button" className="search-trigger" onClick={() => setPalette(true)} aria-label="Search">
                <Icon name="search" size={15} />
                <span className="label">Search or jump to…</span>
                <span className="kbd">{mac ? '⌘K' : 'Ctrl K'}</span>
              </button>
              <NetworkStatus />
              <Notifications />
            </div>
          </div>
        </header>
        <main className="main" id="main">
          <div key={loc.pathname} className="sheet">
            <Suspense fallback={<Loading />}><Outlet /></Suspense>
          </div>
        </main>
      </div>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <ActivatePrompt />
    </div>
  );
}

export function SiteHeader({ dark, landing }: { dark?: boolean; landing?: boolean }) {
  const me = useMe();
  const { pathname } = useLocation();
  return (
    <header className={`site-top${dark ? ' dark' : ''}${landing ? ' landing-header' : ''}`}>
      <div className="site-top-in">
        <Brand dark={dark} />
        <nav className="site-nav" aria-label={landing ? 'Explore Warrant Desk' : 'Public record'}>
          {landing ? (
            <>
              <a href="#how-it-works">How it works</a>
              <Link to="/public/log?tab=events">Public log</Link>
              <Link to="/public/council">Council</Link>
            </>
          ) : PUBLIC_NAV.map((i) => <Link key={i.to} to={i.to} className={pathname.startsWith(i.to) ? 'active' : ''}>{i.short ?? i.label}</Link>)}
        </nav>
        <div className="end">
          {me.data ? (
            <Link className="btn sm pri" to="/home">Open Warrant Desk <Icon name="arrow" size={14} /></Link>
          ) : (
            <>
              <Link className="btn sm sec" to="/signin">Sign in</Link>
              <Link className="btn sm pri" to="/signup">Open an account</Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="foot">
      <div className="foot-in">
        <span className="row-s"><BrandMark size={16} /> Warrant Desk · confidential USDC on Stellar {chain.network}</span>
        <nav>
          {PUBLIC_NAV.map((i) => <Link key={i.to} to={i.to}>{i.label}</Link>)}
          <a href={`https://stellar.expert/explorer/testnet/contract/${chain.contracts.registry}`} target="_blank" rel="noreferrer">Registry contract</a>
        </nav>
      </div>
    </footer>
  );
}

/** Public pages: readable by anyone, signed in or not. */
export function PublicShell() {
  const me = useMe();
  const { pathname } = useLocation();
  if (me.isLoading) return <Loading />;
  if (me.data) return <AppShell />;
  return (
    <div className="site">
      <SiteHeader />
      <main className="page" id="main" style={{ flex: 1, width: '100%' }}>
        <div key={pathname} className="sheet">
          <Suspense fallback={<Loading />}><Outlet /></Suspense>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

const GUARANTEES: [string, string, string][] = [
  ['lock', 'Private by default', 'Balances and amounts are encrypted on Stellar. The operator cannot read them.'],
  ['users', 'Two of three to open', 'Only an approved warrant opens one account for one period, and two independent custodians must agree.'],
  ['archive', 'Nothing happens quietly', 'Every filing, vote, refusal and disclosure is on a public log anyone can check.'],
];

/** The frame of the sign-in, sign-up and invitation screens. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-side">
        <Brand dark />
        <div className="stack-l" style={{ marginTop: 'auto', marginBottom: 'auto', position: 'relative', zIndex: 1 }}>
          <h2>Private by default.<br /><span className="unsealed">Open only by warrant.</span></h2>
          <div className="stack">
            {GUARANTEES.map(([icon, t, d]) => (
              <div key={t} className="guarantee"><Icon name={icon} size={18} /><span><b>{t}</b>{d}</span></div>
            ))}
          </div>
        </div>
        <span className="xs auth-note" style={{ position: 'relative', zIndex: 1 }}>Confidential USDC on Stellar {chain.network}</span>
      </aside>
      <main className="auth-main" id="main">
        <div className="top"><span className="auth-brand"><Brand /></span><Link to="/public/log">Public record</Link></div>
        <div className="auth-form">{children}</div>
      </main>
    </div>
  );
}
