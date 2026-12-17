export function short(id: string, head = 4, tail = 4): string {
  if (!id || id.length <= head + tail + 1) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function date(iso: string): string {
  return dateFmt.format(new Date(iso));
}

export function dateTime(iso: string): string {
  return dateTimeFmt.format(new Date(iso));
}

export function range(from: string, to: string): string {
  return `${date(from)} – ${date(to)}`;
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(from.slice(0, 10));
  const b = Date.parse(to.slice(0, 10));
  return Math.round((b - a) / 86_400_000) + 1;
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

export function isoDay(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** Unix seconds as a date. */
export const unixDate = (s: number) => date(new Date(s * 1000).toISOString());
export const unixDateTime = (s: number) => dateTime(new Date(s * 1000).toISOString());

const utcDateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** Warrant periods are whole UTC days. */
const utcDate = (s: number) => utcDateFmt.format(new Date(s * 1000));

/** The first and last day a warrant covers. On-chain the end is the instant after the last day. */
export const periodOf = (w: { from: number; to: number }) => ({ from: utcDate(w.from), to: utcDate(w.to - 1), days: Math.max(1, Math.ceil((w.to - w.from) / 86_400)) });

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** USDC has 7 decimals on Stellar. Shown with two, and rounded down so a balance is never overstated. */
export function usdcPlain(stroops: bigint): string {
  const neg = stroops < 0n;
  const v = neg ? -stroops : stroops;
  const frac = (v % 10_000_000n).toString().padStart(7, '0').slice(0, 2);
  return `${neg ? '−' : ''}${(v / 10_000_000n).toLocaleString('en-GB')}.${frac}`;
}

/** The exact amount, as typed into a form. */
export function usdcInput(stroops: bigint): string {
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${stroops / 10_000_000n}${frac ? `.${frac.padEnd(2, '0')}` : ''}`;
}

export const usdc = (stroops: bigint) => `${usdcPlain(stroops)} USDC`;

export function parseUsdc(input: string): bigint {
  const m = /^\s*(\d+)(?:\.(\d{0,7}))?\s*$/.exec(input.replace(/,/g, ''));
  if (!m) throw new Error('Enter an amount like 1250.00.');
  return BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'));
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "3 hours ago", "in 2 days": for times near now; exact dates belong in titles. */
export function ago(iso: string | number): string {
  const t = typeof iso === 'number' ? iso * 1000 : Date.parse(iso);
  const s = Math.round((t - Date.now()) / 1000);
  const a = Math.abs(s);
  if (a < 45) return s <= 0 ? 'just now' : 'in a moment';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86_400 * 30) return rtf.format(Math.round(s / 86_400), 'day');
  if (a < 86_400 * 365) return rtf.format(Math.round(s / (86_400 * 30)), 'month');
  return rtf.format(Math.round(s / (86_400 * 365)), 'year');
}
