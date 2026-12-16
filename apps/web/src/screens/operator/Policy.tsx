import { useState } from 'react';
import { addDeny, profileFor, useStore } from '../../lib/backend';
import { countryName, COUNTRIES } from '../../lib/countries';
import { date, money } from '../../lib/format';
import type { RequesterKind } from '../../lib/types';
import { Addr, CountrySelect, Field, Note, PageHead, Tag } from '../../ui/kit';
import { RoleShell } from '../../ui/shell';

const KINDS: [RequesterKind, string][] = [
  ['tax', 'Tax'],
  ['regulator', 'Regulator / FIU'],
  ['court', 'Court'],
];

export default function OperatorPolicy() {
  const s = useStore();
  const [look, setLook] = useState('KE');
  const [deny, setDeny] = useState({ account: '', reason: '' });
  const lp = profileFor(s, look);
  const localCount = s.profiles.reduce((a, p) => a + (p.countries === 'all-others' ? 0 : p.countries.length), 0);

  return (
    <RoleShell role="operator">
      <PageHead
        title="Policy & deny list"
        sub="Rule profiles per jurisdiction, enforced by the operator-policy contract. Changes need 2 of 3 custodians and a 7-day timelock."
      />
      <div className="stack-l">
        <section className="card scroll-x">
          <div className="card-h">
            <h3>Jurisdiction profiles</h3>
            <span className="xs muted">
              {localCount} countries have a local template · the other {COUNTRIES.length - localCount} use the global baseline · templates, not legal advice
            </span>
          </div>
          <table className="t">
            <thead>
              <tr>
                <th>Profile</th>
                <th>Covers</th>
                {KINDS.map(([, l]) => (
                  <th key={l}>{l}: max window · embargo · access</th>
                ))}
                <th>Basic KYC limit</th>
              </tr>
            </thead>
            <tbody>
              {s.profiles.map((p) => (
                <tr key={p.id}>
                  <th>{p.name}</th>
                  <td className="small">{p.countries === 'all-others' ? 'Every other country' : p.countries.length > 3 ? `${p.countries.length} countries` : p.countries.map(countryName).join(', ')}</td>
                  {KINDS.map(([k]) => {
                    const r = p.rules[k];
                    return (
                      <td key={k} className="small nowrap">
                        {r.maxWindowDays ?? 'per order'}
                        {r.maxWindowDays ? 'd' : ''} · {r.maxEmbargoDays ? `${r.maxEmbargoDays}d` : 'none'} · {r.expiryDays}d
                      </td>
                    );
                  })}
                  <td className="small">{money(p.kycLimits.basicMonthlyUsd)}/mo</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <div className="grid2">
          <section className="card card-p stack">
            <h3>Which rules apply to…</h3>
            <Field label="Country of residence" htmlFor="lk">
              <CountrySelect id="lk" value={look} onChange={setLook} />
            </Field>
            <div className="stack-s small">
              <div>
                <Tag tone={lp.id === 'baseline' ? 'info' : 'ok'}>{lp.name}</Tag>
              </div>
              {KINDS.map(([k, l]) => (
                <div key={k}>
                  <strong>{l}:</strong> {lp.rules[k].maxWindowDays ? `up to ${lp.rules[k].maxWindowDays} days per warrant` : 'window set by the order'},{' '}
                  {lp.rules[k].maxEmbargoDays ? `notice may be delayed up to ${lp.rules[k].maxEmbargoDays} days` : 'holder told at once'}, access lasts{' '}
                  {lp.rules[k].expiryDays} days.
                </div>
              ))}
              <div className="muted">Only {countryName(look)}'s own accredited authorities can file for its residents.</div>
            </div>
          </section>

          <section className="card">
            <div className="card-h">
              <h3>Deny list · {s.deny.length}</h3>
              <span className="xs muted">Transfers to or from these fail on-chain</span>
            </div>
            <table className="t">
              <tbody>
                {s.deny.map((d) => (
                  <tr key={d.account}>
                    <th>
                      <Addr id={d.account} name={d.name} />
                    </th>
                    <td className="small">{d.reason}</td>
                    <td className="nowrap small">{date(d.addedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <form
              className="card-f stack-s"
              onSubmit={(e) => {
                e.preventDefault();
                addDeny(deny.account.trim(), deny.reason.trim());
                setDeny({ account: '', reason: '' });
              }}
            >
              <div className="row">
                <select className="in grow" style={{ width: 'auto' }} value={deny.account} onChange={(e) => setDeny({ ...deny, account: e.target.value })} aria-label="Account to block">
                  <option value="">Choose an account…</option>
                  {s.accounts
                    .filter((a) => !s.deny.some((d) => d.account === a.id))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} · {countryName(a.country)}
                      </option>
                    ))}
                </select>
              </div>
              <div className="row">
                <input className="in grow" style={{ width: 'auto' }} placeholder="Reason (public), e.g. Sanctions list match" value={deny.reason} onChange={(e) => setDeny({ ...deny, reason: e.target.value })} />
                <button className="btn dng" disabled={!deny.account || deny.reason.trim().length < 4}>
                  Add to deny list
                </button>
              </div>
            </form>
          </section>
        </div>
        <Note tone="info" title="Why changes are slow on purpose">
          If Harbor could quietly widen a country's limits, the 2-of-3 vote would mean little. Policy changes are proposed on-chain, need 2 of 3
          custodians, and wait 7 days on the public log before they apply. The deny list is the exception: sanctions hits take effect at once, and
          each one is logged.
        </Note>
      </div>
    </RoleShell>
  );
}
