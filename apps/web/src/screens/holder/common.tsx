import { Link } from 'react-router-dom';
import { accountOf, monthlyLimit, outgoingThisMonth, profileFor, useStore } from '../../lib/backend';
import type { Account, State } from '../../lib/types';
import { money } from '../../lib/format';
import { Icon, Note } from '../../ui/kit';

export function useHolder(): { s: State; me: Account | undefined } {
  const s = useStore();
  const me = accountOf(s, s.session.holderId);
  return { s, me: me?.kind === 'person' ? me : undefined };
}

/** Deterministic stand-in for an on-chain ciphertext. */
export function cipher(seed: string, bytes = 32): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let out = '';
  while (out.length < bytes * 2) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return '0x' + out.slice(0, bytes * 2);
}

export function NoHolder() {
  return (
    <div className="stack" style={{ paddingTop: 40 }}>
      <h2>No account yet</h2>
      <p className="muted">Sign up with your ID to open a confidential USDC account.</p>
      <Link className="btn pri" to="/holder/onboard">
        Sign up
      </Link>
    </div>
  );
}

/** Banner shown while the account cannot transact. */
export function ReviewBanner({ me }: { me: Account }) {
  if (me.review === 'approved') return null;
  if (me.review === 'rejected')
    return (
      <Note tone="bad" title="Account not approved">
        Harbor could not verify your identity. You can't send or receive.
      </Note>
    );
  return (
    <Note tone="warn" icon="clock" title="We're checking your details">
      A reviewer at Harbor is looking at your application. You can't send or receive until it's cleared. Most reviews finish within 1 business day.
    </Note>
  );
}

export function LimitBar({ s, me }: { s: State; me: Account }) {
  const limit = monthlyLimit(s, me);
  const used = outgoingThisMonth(s, me.id);
  const p = profileFor(s, me.country);
  if (limit == null)
    return (
      <div className="row-s small muted" style={{ flexWrap: 'nowrap' }}>
        <Icon name="check" size={14} />
        <span>Full verification · no monthly limit · {p.name}</span>
      </div>
    );
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className="stack-s" style={{ gap: 6 }}>
      <div className="between small">
        <span className="muted">Basic verification · sent this month</span>
        <span className="num">
          {money(used)} of {money(limit)}
        </span>
      </div>
      <div style={{ height: 6, background: 'var(--line)', borderRadius: 6 }} aria-hidden="true">
        <div style={{ width: `${pct}%`, height: 6, background: pct > 85 ? '#f59e0b' : 'var(--teal)', borderRadius: 6 }} />
      </div>
      <Link to="/holder/onboard?upgrade=1" className="small">
        Add proof of address to remove the limit
      </Link>
    </div>
  );
}
