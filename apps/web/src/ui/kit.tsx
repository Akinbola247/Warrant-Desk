/** The shared parts every screen is built from. */
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { contractMessage } from '../lib/errors';
import { ApiError, SentForApproval, chain } from '../lib/client';
import { COUNTRIES, countryName } from '../lib/countries';
import { short } from '../lib/format';
import { type FirstKey, type TermKey, useExplain } from './explain';
import { GLOSSARY } from './words';
import { BrandMark, Icon, type IconName } from './icons';

export { BrandMark, Icon, type IconName };

// ---------------------------------------------------------------- buttons and words

export interface BtnProps {
  children: ReactNode;
  kind?: 'pri' | 'sec' | 'dng';
  sm?: boolean;
  wide?: boolean;
  icon?: IconName;
  /** Opens a page. */
  to?: string;
  /** Opens another site in a new tab. */
  href?: string;
  onClick?: () => void;
  /** Submits the form it is in, or the one with this id. */
  submit?: boolean | string;
  disabled?: boolean;
  busy?: boolean;
  /** Explained once before its first use. */
  first?: FirstKey;
  /** Where a tour step points. */
  tour?: string;
  label?: string;
}

export function Btn({ children, kind = 'sec', sm, wide, icon, to, href, onClick, submit, disabled, busy, first, tour, label }: BtnProps) {
  const explain = useExplain();
  const cls = `btn ${kind}${sm ? ' sm' : ''}${wide ? ' wide' : ''}`;
  const inner = <>{busy ? <Spinner /> : icon && <Icon name={icon} size={17} />}<span>{children}</span></>;
  if (to && !disabled) return <Link className={cls} to={to} data-tour={tour} aria-label={label} onClick={onClick}>{inner}</Link>;
  if (href) return <a className={cls} href={href} target="_blank" rel="noreferrer" aria-label={label}>{inner}</a>;
  return (
    <button
      type={submit ? 'submit' : 'button'}
      form={typeof submit === 'string' ? submit : undefined}
      className={cls}
      disabled={disabled || busy}
      data-tour={tour}
      aria-label={label}
      aria-busy={busy || undefined}
      onClick={onClick && ((e) => (first ? explain.first(first, e.currentTarget, onClick) : onClick()))}
    >
      {inner}
    </button>
  );
}

/** An action or a page that reads as part of the text. */
export function Lnk({ children, to, href, onClick }: { children: ReactNode; to?: string; href?: string; onClick?: () => void }) {
  if (to) return <Link className="lnk" to={to}>{children}</Link>;
  if (href) return <a className="lnk" href={href} target="_blank" rel="noreferrer">{children}</a>;
  return <button type="button" className="lnk" onClick={onClick}>{children}</button>;
}

/** A word that explains itself when pressed. */
export function Term({ k, children }: { k: TermKey; children?: ReactNode }) {
  const { term } = useExplain();
  return <button type="button" className="term" aria-haspopup="dialog" onClick={(e) => { e.stopPropagation(); term(k, e.currentTarget); }}>{children ?? GLOSSARY[k][0]}</button>;
}

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

// ---------------------------------------------------------------- status

export type Tone = 'ok' | 'warn' | 'bad' | 'mut' | 'info' | 'dark';

export const Tag = ({ tone = 'mut', children }: { tone?: Tone; children: ReactNode }) => <span className={`tag ${tone}`}>{children}</span>;

export const WARRANT_STATUS: Record<string, [string, Tone]> = {
  pending: ['Waiting for custodians', 'warn'],
  approved: ['Approved, not yet opened', 'info'],
  disclosed: ['Records opened', 'dark'],
  rejected: ['Refused by custodians', 'bad'],
  withdrawn: ['Withdrawn', 'mut'],
  expired: ['Approval ran out', 'mut'],
};

export function WarrantTag({ status }: { status: string }) {
  const [label, tone] = WARRANT_STATUS[status] ?? [status, 'mut'];
  return <Tag tone={tone}>{label}</Tag>;
}

/** Three custodians, two needed: what each has said so far. */
export function Seats({ votes }: { votes: { seat: number; approve: boolean }[] }) {
  const yes = votes.filter((v) => v.approve).length;
  const no = votes.length - yes;
  return (
    <span className="q3" role="img" aria-label={`${yes} of 3 custodians approved${no ? `, ${no} refused` : ''}`}>
      {[1, 2, 3].map((seat) => {
        const v = votes.find((x) => x.seat === seat);
        return <i key={seat} className={v ? (v.approve ? 'y' : 'n') : ''} />;
      })}
    </span>
  );
}

const NOTE_ICON: Record<string, IconName> = { ok: 'checkc', warn: 'alert', bad: 'alert', info: 'info', mut: 'info' };

/** What is going on, and what to do about it. */
export function Note({ tone = 'mut', title, children, action }: { tone?: Exclude<Tone, 'dark'>; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`note ${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      <Icon name={NOTE_ICON[tone]} size={19} />
      <div className="nb"><b>{title}</b>{children && <p>{children}</p>}</div>
      {action && <div className="na">{action}</div>}
    </div>
  );
}

const sentence = (s: string) => {
  const t = s.trim();
  return t ? `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : t;
};

export const passkeyClosed = (e: unknown) => /NotAllowedError|AbortError|dismissed/.test(`${(e as Error)?.name} ${(e as Error)?.message}`);

/** A failure in plain language. The contract's own code stays available for support. */
export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  if (passkeyClosed(error)) return <Note tone="warn" title="The passkey prompt was closed">Nothing was signed and nothing changed. Try again when you are ready.</Note>;
  if (error instanceof SentForApproval) return <Note tone="info" title="Waiting for approval">{error.message} Nothing has been sent yet. It is listed under Waiting for approval.</Note>;
  if (error instanceof ApiError) {
    const known = contractMessage(error.code);
    if (known) return <Note tone="bad" title="That did not go through">{known}</Note>;
    const title = error.status === 401 ? 'Please sign in again' : error.status === 403 ? 'You do not have permission for this' : error.status === 429 ? 'Too many tries' : error.status === 503 ? 'Not available right now' : 'That did not work';
    return <Note tone="bad" title={title}>{sentence(error.message)}{error.code !== undefined && <> <span className="fine-i">Code {error.code}</span></>}</Note>;
  }
  const msg = String((error as Error)?.message ?? error);
  if (/Failed to fetch|NetworkError|Load failed/.test(msg)) return <Note tone="bad" title="No connection">Warrant Desk could not be reached. Check your connection and try again.</Note>;
  if (/pubKeyCredParams|NotSupportedError/.test(`${(error as Error)?.name} ${msg}`)) return <Note tone="bad" title="This device cannot make the passkey we need">Try another phone, computer or security key.</Note>;
  return <Note tone="bad" title="That did not work">{sentence(msg)}</Note>;
}

/** Runs an async action with busy and error state. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(fn);
  latest.current = fn;
  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await latest.current(...args);
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { run, busy, error, setError };
}

// ---------------------------------------------------------------- loading, empty, failed

export function Loading({ lines = 4, big }: { lines?: number; big?: boolean }) {
  return (
    <div className="skel" role="status" aria-label="Loading">
      {big && <span className="sk big" />}
      {Array.from({ length: lines }, (_, i) => <span key={i} className="sk" style={{ width: `${[92, 78, 86, 64, 72][i % 5]}%` }} />)}
    </div>
  );
}

/** What would be here, why it is empty, and what to do. */
export function Empty({ icon, title, children, action }: { icon: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={26} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div className="acts">{action}</div>}
    </div>
  );
}

export function Failed({ what, retry }: { what: string; retry: () => void }) {
  return (
    <Empty icon="alert" title={what} action={<Btn kind="pri" onClick={retry}>Try again</Btn>}>
      Nothing has been lost or changed. This is usually a short connection problem.
    </Empty>
  );
}

interface QueryLike<T> { data?: T; isPending: boolean; isError: boolean; refetch: () => unknown }

/** Shows what a query returned, or that it is loading, or that it failed and how to retry. */
export function Await<T>({ q, what, lines, children }: { q: QueryLike<T>; what: string; lines?: number; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.isError) return <Failed what={what} retry={() => q.refetch()} />;
  return <Loading lines={lines} />;
}

// ---------------------------------------------------------------- short messages

const TOAST = 'wd-toast';
/** Confirms something that just finished. */
export const toast = (message: string) => window.dispatchEvent(new CustomEvent<string>(TOAST, { detail: message }));

export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t = 0;
    const on = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      window.clearTimeout(t);
      t = window.setTimeout(() => setMsg(null), 4600);
    };
    window.addEventListener(TOAST, on);
    return () => {
      window.removeEventListener(TOAST, on);
      window.clearTimeout(t);
    };
  }, []);
  return createPortal(<div id="toast" aria-live="polite">{msg && <div className="toast"><Icon name="checkc" size={18} />{msg}</div>}</div>, document.body);
}

// ---------------------------------------------------------------- addresses

function useCopied() {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1800);
    return () => clearTimeout(t);
  }, [done]);
  const copy = (value: string) => navigator.clipboard.writeText(value).then(() => setDone(true), () => toast('Copying is blocked by this browser. Select the text instead.'));
  return [done, copy] as const;
}

export function CopyBtn({ value, what = 'address', children = 'Copy' }: { value: string; what?: string; children?: ReactNode }) {
  const [done, copy] = useCopied();
  return <Btn sm icon={done ? 'check' : 'copy'} label={done ? 'Copied' : `Copy ${what}`} onClick={() => copy(value)}>{done ? 'Copied' : children}</Btn>;
}

/** A Stellar address, shortened, with the full value on hover. */
export const Addr = ({ id }: { id: string }) => <span className="addr" title={id}>{short(id, 5, 4)}</span>;

export const AddrFull = ({ value, what }: { value: string; what?: string }) => <div className="afull"><code>{value}</code><CopyBtn value={value} what={what} /></div>;

const EXPLORER = `https://stellar.expert/explorer/${chain.network === 'testnet' ? 'testnet' : 'public'}`;
export const explorerContract = (id: string) => `${EXPLORER}/${id.startsWith('C') ? 'contract' : 'account'}/${id}`;

/** The public proof of something, on a Stellar explorer. */
export function TxLink({ tx, children = 'View on Stellar' }: { tx?: string | null; children?: ReactNode }) {
  return tx ? <Lnk href={`${EXPLORER}/tx/${tx}`}>{children}</Lnk> : null;
}

export function AccountLink({ id, name }: { id: string; name?: string }) {
  return <span className="alink">{name && <span>{name}</span>}<a className="addr lnk" href={explorerContract(id)} target="_blank" rel="noreferrer" title={`${id}, on a Stellar explorer`}>{short(id, 5, 4)}</a></span>;
}

// ---------------------------------------------------------------- page structure

export function Head({ title, sub, actions, back }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; back?: [string, string] }) {
  return (
    <header className="ph">
      {back && <Link className="crumb" to={back[1]}><Icon name="back" size={15} />{back[0]}</Link>}
      <div className="ph-row">
        <div><h1 tabIndex={-1}>{title}</h1>{sub && <p className="sub">{sub}</p>}</div>
        {actions && <div className="acts">{actions}</div>}
      </div>
    </header>
  );
}

export function Sec({ title, sub, right, tour, children }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; tour?: string; children: ReactNode }) {
  return (
    <section className="sec" data-tour={tour}>
      {title && <div className="sec-h"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{right}</div>}
      {children}
    </section>
  );
}

export interface RowProps { icon?: IconName; tone?: 'warn' | 'ok' | 'brand'; title: ReactNode; children?: ReactNode; right?: ReactNode; to?: string; onClick?: () => void }

export function Row({ icon, tone, title, children, right, to, onClick }: RowProps) {
  const inner = (
    <>
      {icon && <span className={`ri ${tone ?? ''}`}><Icon name={icon} /></span>}
      <span className="rb"><b>{title}</b>{children && <span>{children}</span>}</span>
      {right && <span className="rr">{right}</span>}
      {(to || onClick) && <Icon name="chev" size={16} />}
    </>
  );
  if (to) return <Link className="row" to={to}>{inner}</Link>;
  if (onClick) return <button type="button" className="row" onClick={onClick}>{inner}</button>;
  return <div className="row">{inner}</div>;
}

export const Rows = ({ children, tour }: { children: ReactNode; tour?: string }) => <div className="rows" data-tour={tour}>{children}</div>;

/** A table that becomes labelled blocks on a phone. `n:` marks a column of numbers. */
export function Table({ cols, rows, foot }: { cols: string[]; rows: { key: string | number; cells: ReactNode[] }[]; foot?: ReactNode }) {
  const name = (c: string) => c.replace(/^n:/, '');
  const num = (c: string) => (c.startsWith('n:') ? 'n' : undefined);
  return (
    <>
      <div className="tw">
        <table className="t">
          <thead><tr>{cols.map((c) => <th key={c} scope="col" className={num(c)}>{name(c)}</th>)}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={i} data-l={name(cols[i])} className={num(cols[i])}>{c === '' || c === null || c === undefined || c === false ? null : <div>{c}</div>}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {foot && <p className="tf">{foot}</p>}
    </>
  );
}

/** Tabs. With `fold`, a phone shows one button naming the open tab, and the tabs in a menu under it. */
export function Tabs<K extends string>({ tabs, value, onChange, fold }: { tabs: [K, ReactNode, number?][]; value: K; onChange: (k: K) => void; fold?: string }) {
  const pop = usePopover();
  const list = (
    <div className={`tabs${pop.open ? ' open' : ''}`} role="tablist">
      {tabs.map(([k, label, n]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} data-tour={`tab-${k}`} onClick={() => { onChange(k); pop.setOpen(false); }}>{label}{n ? <i>{n}</i> : null}</button>
      ))}
    </div>
  );
  if (!fold) return list;
  const cur = tabs.find(([k]) => k === value);
  return (
    <div className="tabf" ref={pop.ref}>
      <button type="button" className="pubm" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Icon name={pop.open ? 'x' : 'menu'} size={20} /><span><small>{fold}</small><b>{cur?.[1]}</b></span>
      </button>
      {list}
    </div>
  );
}

export const KV = ({ rows }: { rows: ([ReactNode, ReactNode] | null | false | undefined)[] }) => (
  <dl className="kv">{rows.map((r, i) => r && <div key={i}><dt>{r[0]}</dt><dd>{r[1]}</dd></div>)}</dl>
);

export interface TrackStep { title: ReactNode; detail?: ReactNode; state: 'done' | 'now' | 'bad' | 'todo' }

/** Where something stands, and what comes next. */
export const Track = ({ steps }: { steps: TrackStep[] }) => (
  <ol className="track">
    {steps.map((s, i) => (
      <li key={i} className={s.state} aria-current={s.state === 'now' ? 'step' : undefined}>
        <span className="dot">{s.state === 'done' ? <Icon name="check" size={13} /> : s.state === 'bad' ? <Icon name="x" size={12} /> : null}</span>
        <b>{s.title}</b><span>{s.detail}</span>
      </li>
    ))}
  </ol>
);

export type CheckState = 'ok' | 'warn' | 'bad' | 'todo';
export const Checks = ({ items }: { items: ([CheckState, ReactNode, ReactNode?] | null | false | undefined)[] }) => (
  <ul className="checks">
    {items.map((c, i) => c && (
      <li key={i} className={c[0]}>
        <Icon name={({ ok: 'checkc', warn: 'alert', bad: 'ban', todo: 'clock' } as const)[c[0]]} size={19} />
        <div><b>{c[1]}</b>{c[2] && <span>{c[2]}</span>}</div>
      </li>
    ))}
  </ul>
);

/** What the app is doing now, what is done and, when known, what is left. */
export function Flow({ steps, plan = [], error, onRetry, onStop }: { steps: string[]; plan?: string[]; error?: unknown; onRetry?: () => void; onStop?: () => void }) {
  if (!steps.length && !error) return null;
  const left = plan.slice(steps.length ? plan.indexOf(steps[steps.length - 1]) + 1 : 0).filter((p) => !steps.includes(p));
  return (
    <div className="flow" role="status">
      <ol>
        {steps.map((s, i) => {
          const last = i === steps.length - 1;
          return <li key={i} className={last ? (error ? 'bad' : 'now') : 'done'}><span className="dot">{!last && <Icon name="check" size={13} />}</span>{s}</li>;
        })}
        {left.map((s, i) => <li key={`left-${i}`}><span className="dot" />{s}</li>)}
      </ol>
      {error ? <ErrorNote error={error} /> : null}
      {error && (onRetry || onStop) ? <div className="acts">{onRetry && <Btn sm kind="pri" onClick={onRetry}>Try again</Btn>}{onStop && <Btn sm onClick={onStop}>Stop</Btn>}</div> : null}
    </div>
  );
}

export interface SetupItem { title: string; body: ReactNode; done?: boolean; waiting?: boolean; action?: ReactNode }

/** What is left to set up. It goes away when the person hides it, or is never shown again once done. */
export function SetupList({ items, onHide }: { items: SetupItem[]; onHide?: () => void }) {
  const left = items.filter((i) => !i.done).length;
  return (
    <section className="setup" data-tour="setup">
      <div className="sec-h">
        <div><h2>{left ? 'Finish setting up' : 'You’re all set'}</h2><p>{left ? `${items.length - left} of ${items.length} done` : 'Everything on this list is done.'}</p></div>
        {onHide && <Btn sm onClick={onHide}>Hide this</Btn>}
      </div>
      <ol>
        {items.map((i, n) => (
          <li key={i.title} className={i.done ? 'done' : i.waiting ? 'wait' : ''}>
            <span className="dot">{i.done ? <Icon name="check" size={13} /> : i.waiting ? <Icon name="clock" size={13} /> : n + 1}</span>
            <div><b>{i.title}</b><span>{i.body}</span></div>
            {!i.done && i.action}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------- forms

interface FieldBase { label: ReactNode; help?: ReactNode; error?: ReactNode; optional?: boolean; id?: string }

function Wrap({ id, label, help, error, optional, after, children }: FieldBase & { id: string; after?: ReactNode; children: ReactNode }) {
  return (
    <div className={`fld${error ? ' err' : ''}`}>
      <label htmlFor={id}>{label}{optional && <i> optional</i>}</label>
      {help && <p className="fh" id={`${id}-h`}>{help}</p>}
      {children}
      {after}
      {error && <p className="fe" id={`${id}-e`}><Icon name="alert" size={15} />{error}</p>}
    </div>
  );
}

const described = (id: string, f: FieldBase) => ({ 'aria-invalid': f.error ? true : undefined, 'aria-describedby': [f.error && `${id}-e`, f.help && `${id}-h`].filter(Boolean).join(' ') || undefined });

export function TextField({ value, onChange, type = 'text', mode, unit, mono, placeholder, max, autoComplete = 'off', disabled, min, maxDate, required, autoFocus, ...f }: FieldBase & {
  value: string; onChange: (v: string) => void; type?: string; mode?: 'decimal' | 'numeric' | 'email' | 'search'; unit?: string; mono?: boolean; placeholder?: string; max?: number;
  autoComplete?: string; disabled?: boolean; min?: string; maxDate?: string; required?: boolean; autoFocus?: boolean;
}) {
  const auto = useId();
  const id = f.id ?? auto;
  return (
    <Wrap {...f} id={id}>
      <span className="inw">
        <input
          id={id} type={type} inputMode={mode} value={value} placeholder={placeholder} maxLength={max} className={mono ? 'mono' : undefined} autoComplete={autoComplete}
          disabled={disabled} min={min} max={maxDate} required={required} autoFocus={autoFocus} spellCheck={mono || type === 'email' ? false : undefined} autoCapitalize={mono || type === 'email' ? 'none' : undefined}
          onChange={(e) => onChange(e.target.value)} {...described(id, f)}
        />
        {unit && <em>{unit}</em>}
      </span>
    </Wrap>
  );
}

export function AreaField({ value, onChange, rows = 3, max, placeholder, ...f }: FieldBase & { value: string; onChange: (v: string) => void; rows?: number; max?: number; placeholder?: string }) {
  const auto = useId();
  const id = f.id ?? auto;
  return (
    <Wrap {...f} id={id} after={max ? <p className="fc">{value.length} of {max}</p> : undefined}>
      <textarea id={id} rows={rows} value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} {...described(id, f)} />
    </Wrap>
  );
}

export function SelectField({ value, onChange, options, placeholder, disabled, ...f }: FieldBase & { value: string; onChange: (v: string) => void; options: [string, string][]; placeholder?: string; disabled?: boolean }) {
  const auto = useId();
  const id = f.id ?? auto;
  return (
    <Wrap {...f} id={id}>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} {...described(id, f)}>
        {placeholder && <option value="" disabled>{placeholder}</option>}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Wrap>
  );
}

export const CountryField = ({ exclude, ...p }: FieldBase & { value: string; onChange: (v: string) => void; exclude?: string[] }) => (
  <SelectField {...p} placeholder="Choose a country" options={COUNTRIES.filter((c) => !exclude?.includes(c.code)).map((c) => [c.code, c.name])} />
);

export const Country = ({ code }: { code: string }) => <>{countryName(code)}</>;

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return <label className="chk"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{children}</span></label>;
}

/** A choice between a few described options. */
export function Options<K extends string>({ options, value, onChange, label }: { options: [K, ReactNode, ReactNode?][]; value: K | null; onChange: (k: K) => void; label: string }) {
  return (
    <div className="opts" role="group" aria-label={label}>
      {options.map(([k, t, d]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}><b>{t}</b>{d && <span>{d}</span>}</button>)}
    </div>
  );
}

export const onSubmit = (fn: () => void) => (e: FormEvent) => {
  e.preventDefault();
  fn();
};

// ---------------------------------------------------------------- dialogs

const focusables = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>('a[href],button:not([disabled]):not([tabindex="-1"]),input:not([disabled]),select,textarea,summary')].filter((e) => e.getClientRects().length);

/** Keeps the keyboard inside an open dialog, closes it on Escape, and gives focus back afterwards. */
export function useModal(onEscape: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const esc = useRef(onEscape);
  esc.current = onEscape;
  // Read before anything inside takes the focus.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const box = ref.current;
    // A field that asked for the focus keeps it.
    if (!box?.contains(document.activeElement)) (box?.querySelector<HTMLElement>('[data-focus]') ?? box)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const b = ref.current;
      // Only the dialog on top answers.
      const open = document.querySelectorAll('[data-modal]');
      if (!b || open[open.length - 1] !== b) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        esc.current();
      }
      if (e.key !== 'Tab') return;
      const f = focusables(b);
      if (!f.length) return;
      const a = document.activeElement;
      if (!b.contains(a)) { e.preventDefault(); f[0].focus(); }
      else if (e.shiftKey && a === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      before?.focus?.({ preventScroll: true });
    };
  }, [before]);
  return ref;
}

/** A dialog, or with `side` a panel at the edge of the screen. On a phone both rise from the bottom. */
export function Dialog({ title, sub, side, footer, onClose, busy, children }: { title: ReactNode; sub?: ReactNode; side?: boolean; footer?: ReactNode; onClose: () => void; busy?: boolean; children: ReactNode }) {
  const close = () => !busy && onClose();
  const ref = useModal(close);
  const id = useId();
  return createPortal(
    <div className={`ov${side ? ' side' : ''}`}>
      <button type="button" className="ovx" tabIndex={-1} aria-hidden="true" onClick={close} />
      <div className="dlg" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref} data-modal tabIndex={-1}>
        <header>
          <div><h2 id={id} tabIndex={-1} data-focus>{title}</h2>{sub && <p>{sub}</p>}</div>
          <button type="button" className="icb" onClick={close} disabled={busy} aria-label="Close"><Icon name="x" size={20} /></button>
        </header>
        <div className="db">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** Closes a menu on outside press and Escape. */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T>(null);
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

// ---------------------------------------------------------------- files

export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- invitations

export interface Invitation {
  id: string;
  link: string;
  emailed: boolean;
  emailError?: string;
}

/** What became of an invitation just created: emailed, or a link to hand over. */
export function InvitationResult({ to, inv }: { to: string; inv: Invitation }) {
  return (
    <>
      <Note tone={inv.emailed ? 'ok' : 'warn'} title={inv.emailed ? `Invitation sent to ${to}` : 'The email could not be sent'}>
        {inv.emailed ? 'You can also share the link yourself.' : `Copy the link below and send it to ${to} yourself.`}
      </Note>
      <AddrFull value={inv.link} what="invitation link" />
      <p className="fine">The link works once, only for {to}, and expires in 14 days.</p>
    </>
  );
}
