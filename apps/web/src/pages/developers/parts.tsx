/** Pieces shared by the developer pages. */
import type { ReactNode } from 'react';
import type { NewKey } from '../../lib/developers';
import { AddrFull, AreaField, CopyBtn, Note } from '../../ui/kit';

/** Turns the origins field (one per line, or commas) into a list, checking each like the API does. */
export function parseOrigins(text: string): { list: string[]; error?: string } {
  const raw = text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const list: string[] = [];
  for (const r of raw) {
    let u: URL;
    try {
      u = new URL(r);
    } catch {
      return { list, error: `“${r}” is not a web address. Write it like https://app.example.com.` };
    }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { list, error: `“${r}” must start with https:// (http:// only for localhost).` };
    if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) return { list, error: `“${r}” should be only the scheme, host and port, like https://app.example.com.` };
    if (!list.includes(u.origin)) list.push(u.origin);
  }
  if (list.length > 20) return { list, error: 'At most 20 web addresses.' };
  return { list };
}

export function OriginsField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <AreaField
      label="Allowed web addresses"
      optional
      rows={3}
      value={value}
      onChange={onChange}
      placeholder={'https://app.example.com\nhttp://localhost:5173'}
      help="The sites whose pages may use your publishable key, one per line. Browsers name the site on every request, so the key does not work anywhere else."
      error={error}
    />
  );
}

/** A key shown in full. A secret key is shown only this once. */
export function KeyReveal({ k }: { k: NewKey }) {
  const secret = k.kind === 'secret';
  return (
    <div className="keyrev">
      <b>{secret ? 'Secret key' : 'Publishable key'}</b>
      <AddrFull value={k.token} what={secret ? 'secret key' : 'publishable key'} />
      {secret ? (
        <Note tone="warn" title="Copy it now: it is not shown again">Keep it on your server, like a password. Warrant Desk stores only a fingerprint of it. If it is lost or leaks, roll it to get a new one.</Note>
      ) : (
        <p className="fine">Goes in your web pages. It is not a secret: it only works from your allowed web addresses.</p>
      )}
    </div>
  );
}

/** A block of code with a copy button. */
export function Code({ children, lang }: { children: string; lang?: string }) {
  return (
    <div className="codeb">
      <div className="codeh"><span>{lang}</span><CopyBtn value={children} what="code" /></div>
      <pre><code>{children}</code></pre>
    </div>
  );
}

/** A small figure with a label, for an overview. */
export const Stat = ({ label, value, foot }: { label: string; value: ReactNode; foot?: ReactNode }) => (
  <div className="stat"><span>{label}</span><b>{value}</b>{foot && <small>{foot}</small>}</div>
);
