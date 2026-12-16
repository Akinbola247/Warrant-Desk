import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError } from '../lib/client';
import { COUNTRIES, countryName } from '../lib/countries';
import { short } from '../lib/format';

// ---------------------------------------------------------------- icons

const PATHS: Record<string, ReactNode> = {
  shield: <><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z" /><path d="M9 12l2 2 4-4" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></>,
  building: <><rect x="4" y="3" width="16" height="18" rx="1.5" /><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3" /></>,
  landmark: <><path d="M3 21h18M5 21V10M19 21V10M9.5 21V10M14.5 21V10M2 10l10-6 10 6z" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3M18 5l2 2" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" /></>,
  send: <><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4z" /></>,
  receive: <><path d="M12 3v14M5 10l7 7 7-7M4 21h16" /></>,
  home: <><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /></>,
  doc: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></>,
  docCheck: <><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4" /><path d="M9 14l2 2 4-4" /></>,
  list: <><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></>,
  check: <path d="M20 6L9 17l-5-5" />,
  checkCircle: <><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>,
  x: <path d="M18 6L6 18M6 6l12 12" />,
  xCircle: <><circle cx="12" cy="12" r="9" /><path d="M15 9l-6 6M9 9l6 6" /></>,
  alert: <><path d="M10.3 4.2L2.5 18a2 2 0 001.7 3h15.6a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" /><path d="M12 10v4M12 17.5h.01" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5h.01" /></>,
  lock: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 018 0v4" /></>,
  unlock: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 017.8-1.2" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  hourglass: <><path d="M6 3h12M6 21h12M7 3v3a5 5 0 005 5 5 5 0 005-5V3M7 21v-3a5 5 0 015-5 5 5 0 015 5v3" /></>,
  download: <><path d="M12 3v12M6 11l6 6 6-6M4 21h16" /></>,
  upload: <><path d="M12 21V9M6 13l6-6 6 6M4 3h16" /></>,
  refresh: <><path d="M21 12a9 9 0 11-3-6.7L21 8" /><path d="M21 3v5h-5" /></>,
  back: <path d="M15 18l-6-6 6-6" />,
  chevron: <path d="M9 18l6-6-6-6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  updown: <><path d="M8 9l4-4 4 4M16 15l-4 4-4-4" /></>,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14.5c2.5 0 4.5 1.5 4.5 4.5" /></>,
  userPlus: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M19 8v6M16 11h6" /></>,
  ban: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>,
  scan: <><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3" /><circle cx="12" cy="11" r="3" /><path d="M7.5 18c1-2 2.6-3 4.5-3s3.5 1 4.5 3" /></>,
  fingerprint: <><path d="M12 11v3a8 8 0 01-1.5 4.7M8.5 8.9A4 4 0 0116 11v1.5M7.3 17A10 10 0 008 13v-2a4 4 0 01.4-1.8M15.6 16a14 14 0 01-1 3.6M4.6 15A12 12 0 005 12v-1a7 7 0 0113.4-2.8M19 14a17 17 0 01-.7 3" /></>,
  archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 001 1h12a1 1 0 001-1V8M10 12h4" /></>,
  scale: <><path d="M12 3v18M7 21h10M5 7h14M5 7l-3 7a4 4 0 006 0zM19 7l-3 7a4 4 0 006 0z" /></>,
  pause: <><path d="M9 5v14M15 5v14" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  bell: <><path d="M6 8a6 6 0 1112 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 003.4 0" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  logout: <><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></>,
  inbox: <><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5.1L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.5-6.9A2 2 0 0016.7 4H7.3a2 2 0 00-1.8 1.1z" /></>,
  server: <><rect x="3" y="4" width="18" height="7" rx="1.5" /><rect x="3" y="13" width="18" height="7" rx="1.5" /><path d="M7 7.5h.01M7 16.5h.01" /></>,
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  copy: <><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" /></>,
  wallet: <><path d="M20 7V5a1 1 0 00-1-1H5a2 2 0 000 4h15a1 1 0 011 1v4" /><path d="M3 6v12a2 2 0 002 2h15a1 1 0 001-1v-3" /><path d="M21 12h-4a2 2 0 000 4h4z" /></>,
  layers: <><path d="M12 2l10 5-10 5L2 7z" /><path d="M2 17l10 5 10-5M2 12l10 5 10-5" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  hash: <path d="M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" />,
  payroll: <><rect x="3" y="6" width="18" height="13" rx="2" /><circle cx="12" cy="12.5" r="2.5" /><path d="M7 3h10" /></>,
};

export function Icon({ name, size = 18, color = 'currentColor', label, stroke = 2 }: { name: keyof typeof PATHS | string; size?: number; color?: string; label?: string; stroke?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ flex: 'none' }}
    >
      {PATHS[name] ?? PATHS.info}
    </svg>
  );
}

// ---------------------------------------------------------------- status

export type Tone = 'ok' | 'warn' | 'bad' | 'mut' | 'info' | 'dark';

/** A status: an icon (or a dot) and a label, never colour alone. */
export function Tag({ tone = 'mut', children, icon }: { tone?: Tone; children: ReactNode; icon?: string }) {
  return (
    <span className={`tag ${tone}`}>
      {icon ? <Icon name={icon} size={12} stroke={2.4} /> : tone !== 'mut' && <span className="dot" />}
      {children}
    </span>
  );
}

export const WARRANT_STATUS: Record<string, [Tone, string, string]> = {
  pending: ['warn', 'Awaiting custodians', 'hourglass'],
  approved: ['info', 'Approved', 'check'],
  rejected: ['bad', 'Rejected', 'x'],
  disclosed: ['ok', 'Disclosed', 'docCheck'],
  withdrawn: ['mut', 'Withdrawn', 'back'],
  expired: ['mut', 'Expired unused', 'clock'],
};

export function WarrantTag({ status }: { status: string }) {
  const [tone, label, icon] = WARRANT_STATUS[status] ?? ['mut', status, 'info'];
  return <Tag tone={tone} icon={icon}>{label}</Tag>;
}

export const PROPOSAL_STATUS: Record<string, [Tone, string, string]> = {
  open: ['warn', 'Voting', 'hourglass'],
  queued: ['info', 'In timelock', 'clock'],
  executed: ['ok', 'In effect', 'check'],
  rejected: ['bad', 'Rejected', 'x'],
  cancelled: ['mut', 'Withdrawn', 'back'],
};

export function ProposalTag({ status }: { status: string }) {
  const [tone, label, icon] = PROPOSAL_STATUS[status] ?? ['mut', status, 'info'];
  return <Tag tone={tone} icon={icon}>{label}</Tag>;
}

/** Three seats, two needed: approvals, rejections and seats yet to vote. */
export function Quorum({ yes, no, label = true }: { yes: number; no: number; label?: boolean }) {
  const seats = [];
  for (let i = 0; i < 3; i++) {
    const k = i < yes ? 'y' : i < yes + no ? 'n' : '';
    seats.push(<i key={i} className={k}>{k === 'y' ? <Icon name="check" size={10} stroke={3.2} /> : k === 'n' ? <Icon name="x" size={10} stroke={3.2} /> : null}</i>);
  }
  const text = yes >= 2 ? '2 of 3 approved' : no >= 2 ? '2 of 3 rejected' : `${yes} of 2 needed`;
  return (
    <span className="quorum" title={`${yes} approved · ${no} rejected · 2 of 3 custodians needed`}>
      <span className="seats" aria-hidden>{seats}</span>
      {label && <span className="label" aria-hidden>{text}</span>}
      <span className="sr">{yes} approved, {no} rejected; two of three custodians needed</span>
    </span>
  );
}

/** @deprecated use Quorum */
export const VoteDots = ({ yes, no }: { yes: number; no: number }) => <Quorum yes={yes} no={no} />;

// ---------------------------------------------------------------- callouts

export function Note({ tone = 'mut', icon, title, children }: { tone?: Exclude<Tone, 'dark'>; icon?: string; title?: ReactNode; children?: ReactNode }) {
  const ic = icon ?? { ok: 'checkCircle', warn: 'alert', bad: 'alert', info: 'info', mut: 'info' }[tone];
  return (
    <div className={`note ${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      <Icon name={ic} size={16} />
      <div className="stack-xs grow">
        {title && <div className="note-t">{title}</div>}
        {children && <div>{children}</div>}
      </div>
    </div>
  );
}

/** A prominent strip at the top of a page: what is going on, and what to do. */
export function Banner({ tone = 'info', icon, title, children, action }: { tone?: 'ok' | 'warn' | 'bad' | 'info' | 'brand' | 'dark'; icon: string; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="banner">
      <span className={`ic-tile ${tone}`}><Icon name={icon} size={18} /></span>
      <div className="grow" style={{ minWidth: 220 }}>
        <b>{title}</b>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}

/** An API or chain error, in plain language, with the contract code when there is one. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  if (error instanceof ApiError) {
    const title = error.status === 401 ? 'Sign in first' : error.status === 403 ? 'Not allowed' : error.status === 503 ? 'Not available yet' : 'That did not work';
    return (
      <Note tone="bad" title={title}>
        {error.message}
        {error.code !== undefined && <span className="err-code"> · contract error {error.code}</span>}
      </Note>
    );
  }
  const msg = String((error as Error)?.message ?? error);
  if (/NotAllowedError|AbortError|dismissed/.test(msg)) return <Note tone="warn" title="Passkey prompt closed">Nothing was signed. Try again when you are ready.</Note>;
  return <Note tone="bad" title="Something went wrong">{msg}</Note>;
}

/** Runs an async action with busy and error state. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(e);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );
  return { run, busy, error, setError };
}

export function Spinner() {
  return <span className="spinner" aria-hidden />;
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <Spinner /> {what}…
    </div>
  );
}

export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3200);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg ? createPortal(<div className="toast" role="status"><Icon name="checkCircle" size={16} />{msg}</div>, document.body) : null, setMsg];
}

// ---------------------------------------------------------------- identifiers

export function Copy({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      title={done ? 'Copied' : 'Copy'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard?.writeText(value).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      <Icon name={done ? 'check' : 'copy'} size={13} />
      {label ? (done ? 'Copied' : label) : <span className="sr">Copy</span>}
    </button>
  );
}

/** A Stellar address, shortened, with the full value on hover and a copy button. */
export function Addr({ id, name, copy = true }: { id: string; name?: string; copy?: boolean }) {
  return (
    <span className="row-s" style={{ gap: 4, flexWrap: 'nowrap', display: 'inline-flex' }}>
      {name && <span>{name}</span>}
      <span className="mono" title={id}>{short(id, 4, 4)}</span>
      {copy && <Copy value={id} />}
    </span>
  );
}

export function Hash({ value, label }: { value: string; label?: ReactNode }) {
  return (
    <div className="stack-s" style={{ gap: 6 }}>
      {label && <span className="lbl">{label}</span>}
      <div className="hash" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}><span className="grow">{value || '—'}</span>{value && <Copy value={value} />}</div>
    </div>
  );
}

const EXPLORER = 'https://stellar.expert/explorer/testnet';

export function TxLink({ tx, label }: { tx?: string | null; label?: string }) {
  if (!tx) return <span className="faint">—</span>;
  return (
    <a className="mono nowrap" style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }} href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer" title={`Transaction ${tx} on stellar.expert`}>
      {label ?? short(tx, 6, 4)}
      <Icon name="external" size={14} />
    </a>
  );
}

export function AccountLink({ id, name }: { id: string; name?: string }) {
  const kind = id.startsWith('C') ? 'contract' : 'account';
  return (
    <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'nowrap' }}>
      {name && <span>{name}</span>}
      <a className="mono" href={`${EXPLORER}/${kind}/${id}`} target="_blank" rel="noreferrer" title={id}>{short(id, 4, 4)}</a>
      <Copy value={id} />
    </span>
  );
}

// ---------------------------------------------------------------- forms

export function Field({ label, help, error, children, htmlFor }: { label: ReactNode; help?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <label className="lbl" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <span className="err">{error}</span> : help && <span className="help">{help}</span>}
    </div>
  );
}

export function CountrySelect({ id, value, onChange, exclude }: { id?: string; value: string; onChange: (c: string) => void; exclude?: string[] }) {
  return (
    <select id={id} className="in" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="" disabled>Choose a country</option>
      {COUNTRIES.filter((c) => !exclude?.includes(c.code)).map((c) => (
        <option key={c.code} value={c.code}>{c.name}</option>
      ))}
    </select>
  );
}

export function Country({ code }: { code: string }) {
  return <span>{countryName(code)}</span>;
}

export function Avatar({ name, tone, size }: { name: string; tone?: 'red' | 'blue' | 'gray'; size?: 'sm' }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
  return <span className={`avatar ${tone ?? ''} ${size ?? ''}`}>{initials || '?'}</span>;
}

/** An empty state: what would be here, and why it is empty. */
export function Empty({ children, title, icon, action }: { children?: ReactNode; title?: ReactNode; icon?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <span className="ic-tile"><Icon name={icon} size={18} /></span>}
      {title && <b>{title}</b>}
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v], i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PageHead({ title, sub, actions, crumb, meta }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumb?: ReactNode; meta?: ReactNode }) {
  return (
    <div className="page-h">
      <div className="grow" style={{ minWidth: 260 }}>
        {crumb}
        <h1>{title}{meta}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

/** A card with a header: title, a line of context, and actions. */
export function Section({ title, sub, actions, children, footer, id }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode; id?: string }) {
  return (
    <section className="card" id={id}>
      {(title || actions) && (
        <div className="card-h">
          <div className="grow"><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
          {actions && <div className="row-s">{actions}</div>}
        </div>
      )}
      {children}
      {footer && <div className="card-f">{footer}</div>}
    </section>
  );
}

export function Stat({ label, value, hint, icon }: { label: ReactNode; value: ReactNode; hint?: ReactNode; icon?: string }) {
  return (
    <div className="stat">
      <span className="k">{icon && <Icon name={icon} size={14} />}{label}</span>
      <span className="v">{value}</span>
      {hint && <span className="h">{hint}</span>}
    </div>
  );
}

/** Underlined tabs. Each tab may carry a count. */
export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: [K, ReactNode, number?][]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="tabs-line" role="tablist">
      {tabs.map(([k, label, n]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>
          {label}
          {n !== undefined && <span className={`count ${n ? '' : 'mut'}`}>{n}</span>}
        </button>
      ))}
    </div>
  );
}

export function Seg<K extends string>({ options, value, onChange, label }: { options: [K, ReactNode][]; value: K; onChange: (k: K) => void; label?: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([k, l]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="search">
      <Icon name="search" size={15} />
      <input className="in" type="search" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
    </div>
  );
}

/** A modal dialog, closed with Escape, the close button or the backdrop. */
export function Dialog({ title, sub, icon, tone = 'brand', children, footer, onClose, wide }: { title: ReactNode; sub?: ReactNode; icon?: string; tone?: 'brand' | 'bad' | 'warn' | 'info' | 'ok'; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('.dialog-b input, .dialog-b select, .dialog-b textarea')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return createPortal(
    <div className="dialog-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="dialog-h">
          {icon && <span className={`ic-tile ${tone}`}><Icon name={icon} size={18} /></span>}
          <div className="grow"><h2>{title}</h2>{sub && <p>{sub}</p>}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>
        <div className="dialog-b">{children}</div>
        {footer && <div className="dialog-f">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export interface LifeStep { label: ReactNode; detail?: ReactNode; state: 'done' | 'now' | 'todo' | 'stop' | 'skip' }

/** A process across the page: where something stands, and what comes next. */
export function Lifecycle({ steps }: { steps: LifeStep[] }) {
  return (
    <ol className="lifecycle">
      {steps.map((s, i) => (
        <li key={i} className={s.state}>
          <span className="bar" />
          <span className="t">
            {s.state === 'done' && <Icon name="check" size={12} stroke={2.6} />}
            {s.state === 'stop' && <Icon name="x" size={12} stroke={2.6} />}
            {s.label}
          </span>
          {s.detail && <span className="d">{s.detail}</span>}
        </li>
      ))}
    </ol>
  );
}

export function VSteps({ steps }: { steps: { title: ReactNode; body?: ReactNode; state: 'done' | 'now' | 'todo' | 'stop' }[] }) {
  return (
    <ol className="vsteps">
      {steps.map((s, i) => (
        <li key={i} className={s.state}>
          <span className="n">{s.state === 'done' ? <Icon name="check" size={13} stroke={2.6} /> : s.state === 'stop' ? <Icon name="x" size={13} stroke={2.6} /> : i + 1}</span>
          <div className="c"><b>{s.title}</b>{s.body && <div className="vs-b">{s.body}</div>}</div>
        </li>
      ))}
    </ol>
  );
}

export function Meter({ value, max, tone }: { value: number; max: number; tone?: 'warn' | 'bad' }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return <div className={`meter ${tone ?? ''}`} role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}><i style={{ width: `${pct}%` }} /></div>;
}

/** Closes a popover on outside click and Escape. */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

// ---------------------------------------------------------------- invitations

export interface Invitation {
  id: string;
  link: string;
  emailed: boolean;
  emailError?: string;
}

/** What became of an invitation just created: emailed, or a link to hand over. */
export function InvitationResult({ to, inv, onClose }: { to: string; inv: Invitation; onClose: () => void }) {
  return (
    <Note tone={inv.emailed ? 'ok' : 'warn'} title={inv.emailed ? `Invitation emailed to ${to}` : `Send this invitation to ${to} yourself`}>
      <div className="stack-s">
        <span className="small">
          {inv.emailed
            ? 'You can also share the link below. It only works when signed in as that email, and it expires in 14 days.'
            : inv.emailError
              ? `Email failed (${inv.emailError}). The link below only works for that email and expires in 14 days.`
              : 'Email is not set up on this server. The link below only works for that email and expires in 14 days.'}
        </span>
        <div className="row" style={{ alignItems: 'center' }}>
          <code className="mono small grow" style={{ wordBreak: 'break-all' }}>{inv.link}</code>
          <Copy value={inv.link} label="Copy link" />
          <button type="button" className="btn sm sec" onClick={onClose}>Done</button>
        </div>
      </div>
    </Note>
  );
}

/**
 * The Warrant Desk mark: the sealed record, a door just ajar in shade, and
 * the light between them. One narrow, accountable opening.
 */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false" style={{ flex: 'none' }}>
      <path fill="#0F766E" d="M8 0h11v32H8a8 8 0 0 1-8-8V8a8 8 0 0 1 8-8Z" />
      <path fill="#5EEAD4" d="M19 0h3.5v32H19z" />
      <path fill="#115E59" d="M22.5 0H24a8 8 0 0 1 8 8v16a8 8 0 0 1-8 8h-1.5z" />
    </svg>
  );
}
