import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { type Proposal, useCouncil, useProposals, useRequesters, useRules } from '../../lib/queries';
import { useTab } from '../../lib/useTab';
import { proposalTitle } from '../../lib/describe';
import { ago, dateTime, unixDateTime } from '../../lib/format';
import { Country, CountrySelect, Dialog, Empty, ErrorNote, Field, Icon, Loading, Note, PageHead, ProposalTag, Quorum, Spinner, Tabs, Tag, TxLink, useAction } from '../../ui/kit';
import { KIND_LABEL } from '../../ui/warrant';
import { type OnChain, useOpOrgs } from './api';

type RuleIn = { on: boolean; max_window_days: number; max_embargo_days: number; expiry_days: number };
type Rule = Omit<RuleIn, 'on'>;
const KIND_INDEX = ['tax_authority', 'financial_regulator', 'court', 'law_enforcement'] as const;
const DEFAULT_RULES: Record<string, RuleIn> = {
  tax_authority: { on: true, max_window_days: 366, max_embargo_days: 0, expiry_days: 30 },
  financial_regulator: { on: true, max_window_days: 366, max_embargo_days: 90, expiry_days: 30 },
  court: { on: true, max_window_days: 1830, max_embargo_days: 180, expiry_days: 60 },
  law_enforcement: { on: false, max_window_days: 180, max_embargo_days: 90, expiry_days: 14 },
};
const RULE_COLS = [
  ['max_window_days', 'Longest period', 'days'],
  ['max_embargo_days', 'Longest seal', 'days'],
  ['expiry_days', 'Approval lasts', 'days'],
] as const;

export default function CouncilAdmin() {
  const qc = useQueryClient();
  const council = useCouncil();
  const proposals = useProposals();
  const orgs = useOpOrgs();
  const rules = useRules();
  const requesters = useRequesters();
  const names = useMemo(() => new Map((requesters.data?.requesters ?? []).map((r) => [r.account, r.name])), [requesters.data]);
  const [tab, setTab] = useTab(['seats', 'rules', 'proposals'] as const, 'seats');
  const [last, setLast] = useState<OnChain | null>(null);
  const [seatFor, setSeatFor] = useState<Record<number, { orgId: string; independent: boolean }>>({});
  const [profileName, setProfileName] = useState('standard');
  const [ruleIn, setRuleIn] = useState(DEFAULT_RULES);
  const [editing, setEditing] = useState(false);
  const [country, setCountry] = useState('');
  const [countryProfile, setCountryProfile] = useState('');
  const [confirm, setConfirm] = useState<{ p: Proposal; op: 'execute' | 'cancel' } | null>(null);

  const done = async (r: OnChain) => {
    setLast(r);
    await Promise.all(['council', 'proposals', 'rules', 'op-orgs'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  const seat = useAction(async (n: number) => done(await api<OnChain>('/operator/custodians/seat', { seat: n, ...seatFor[n] })));
  const replace = useAction(async (n: number) => done(await api<OnChain>('/operator/proposals', { type: 'replaceCustodian', seat: n, ...seatFor[n] })));
  const setProfile = useAction(async () => {
    const r = Object.fromEntries(Object.entries(ruleIn).filter(([, v]) => v.on).map(([k, { on: _on, ...v }]) => [k, v]));
    await done(await api<OnChain>('/operator/proposals', { type: 'setProfile', name: profileName, rules: r }));
    setEditing(false);
  });
  const assign = useAction(async () => done(await api<OnChain>('/operator/proposals', { type: 'assignCountry', country, profile: countryProfile })));
  const refresh = useAction(async () => done(await api<OnChain>('/operator/proposals', { type: 'refreshShares' })));
  const act = useAction(async (p: Proposal, op: 'execute' | 'cancel') => {
    await done(await api<OnChain>(`/operator/proposals/${p.id}/${op}`, {}));
    setConfirm(null);
  });

  if (council.isLoading || orgs.isLoading) return <Loading />;
  const c = council.data!;
  const forming = c.phase === 'forming';
  const custodians = (orgs.data?.organizations ?? []).filter((o) => o.kind === 'custodian');
  const now = Date.now() / 1000;
  const profiles = (rules.data?.profiles ?? {}) as Record<string, Record<string, Rule>>;
  const countries = Object.entries(rules.data?.countries ?? {});
  const all = proposals.data?.proposals ?? [];
  const inFlight = all.filter((p) => p.status === 'open' || p.status === 'queued');

  const loadProfile = (name: string) => {
    const p = profiles[name];
    setProfileName(name);
    if (p) setRuleIn(Object.fromEntries(KIND_INDEX.map((k, i) => [k, p[String(i)] ? { on: true, ...p[String(i)] } : { ...DEFAULT_RULES[k], on: false }])));
    setEditing(true);
  };

  return (
    <div className="stack-l">
      <PageHead
        title="Council and rules"
        sub={forming ? 'While the council forms you seat custodians directly. Once it is active, every change is a proposal the custodians vote on.' : 'Every change is a proposal: two of three custodians approve. Scope and custodian changes then wait 7 days. Authority accreditation on this demo does not wait, and that wait returns before real users.'}
        meta={<Tag tone={forming ? 'warn' : 'ok'}>{forming ? 'Forming' : c.phase === 'resharing' ? 'Resharing' : `Active · epoch ${c.epoch}`}</Tag>}
      />
      {last && <Note tone="ok" title={last.id !== undefined ? `Proposal #${last.id} opened` : 'Recorded on-chain'}>{last.id !== undefined && 'The custodians vote on it next. '}<TxLink tx={last.tx} /></Note>}

      <section className="card">
        <div style={{ padding: '0 20px' }}>
          <Tabs tabs={[['seats', 'Seats', c.seats.filter((s) => s.custodian).length], ['rules', 'Scope rules', Object.keys(profiles).length], ['proposals', 'Proposals', inFlight.length]]} value={tab} onChange={setTab} />
        </div>

        {tab === 'seats' && (
          <div className="card-b stack">
            {!custodians.length && <Note tone="info">Onboard custodian organizations first, under Organizations.</Note>}
            <div className="seat-grid">
              {c.seats.map((s) => {
                const sel = seatFor[s.seat] ?? { orgId: '', independent: s.custodian?.independent ?? true };
                const org = custodians.find((o) => o.id === sel.orgId);
                const ready = org && org.account && org.node_address && org.node_seat === s.seat;
                return (
                  <div key={s.seat} className="seat-card">
                    <div className="between"><span className="lbl">Seat {s.seat}</span>{s.custodian ? <Tag tone={s.custodian.accepted ? 'ok' : 'warn'} icon={s.custodian.accepted ? 'check' : 'clock'}>{s.custodian.accepted ? 'Accepted' : 'Awaiting acceptance'}</Tag> : <Tag>Vacant</Tag>}</div>
                    {s.custodian ? (
                      <><b>{s.custodian.name}</b><span className="xs muted">{s.custodian.independent ? 'Independent' : 'Operator-run'} · {s.custodian.key_share ? 'key share posted' : 'no key share yet'}</span></>
                    ) : <span className="small muted">No custodian</span>}
                    {(forming || s.custodian) && (
                      <div className="stack-s" style={{ marginTop: 8, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
                        <select className="in" value={sel.orgId} onChange={(e) => setSeatFor({ ...seatFor, [s.seat]: { ...sel, orgId: e.target.value } })} aria-label={`Custodian for seat ${s.seat}`}>
                          <option value="">{s.custodian ? 'Replace with…' : 'Choose a custodian'}</option>
                          {custodians.map((o) => <option key={o.id} value={o.id}>{o.legal_name}</option>)}
                        </select>
                        <label className="check small"><input type="checkbox" checked={sel.independent} onChange={(e) => setSeatFor({ ...seatFor, [s.seat]: { ...sel, independent: e.target.checked } })} /> Independent of the operator</label>
                        {org && !org.account && <span className="xs bad-text">It has not created its account yet.</span>}
                        {org?.account && !org.node_address && <span className="xs bad-text">It has not activated its node yet.</span>}
                        {org?.node_seat && org.node_seat !== s.seat && <span className="xs bad-text">This custodian activated the node for seat {org.node_seat}. Seat them there.</span>}
                        {forming ? (
                          <button className="btn sm pri" disabled={!ready || seat.busy} onClick={() => seat.run(s.seat)}>{seat.busy && <Spinner />}{s.custodian ? 'Reseat' : 'Seat'}</button>
                        ) : (
                          <button className="btn sm sec" disabled={!ready || replace.busy} onClick={() => replace.run(s.seat)}>{replace.busy && <Spinner />}Propose replacement</button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <ErrorNote error={seat.error ?? replace.error} />
            <span className="small muted">At least two of the three custodians must be independent of the operator. Each must have created its organization account and activated its node.</span>
          </div>
        )}

        {tab === 'rules' && (
          <div className="card-b stack-l">
            {forming && <Note tone="mut">Rules are proposals; they can be opened once the council is active.</Note>}
            <div className="section-h">
              <div><h3>Profiles in force</h3><p className="small muted">A profile sets, per kind of authority, how far back a warrant may reach, how long it may stay sealed, and how long an approval lasts.</p></div>
              <button className="btn sm sec" disabled={forming} onClick={() => { setProfileName(''); setRuleIn(DEFAULT_RULES); setEditing(true); }}><Icon name="plus" size={14} />New profile</button>
            </div>
            {!Object.keys(profiles).length ? <Empty icon="scale" title="No profiles yet">Until a profile exists, no authority can file.</Empty> : (
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>Profile</th>{KIND_INDEX.map((k) => <th key={k}>{KIND_LABEL[k]}</th>)}<th>Countries</th><th /></tr></thead>
                  <tbody>
                    {Object.entries(profiles).map(([name, p]) => (
                      <tr key={name}>
                        <th className="mono">{name}</th>
                        {KIND_INDEX.map((k, i) => {
                          const r = p[String(i)];
                          return <td key={k} className="small">{r ? <>{r.max_window_days}d period<span className="sub">seal {r.max_embargo_days}d · lasts {r.expiry_days}d</span></> : <span className="muted">May not file</span>}</td>;
                        })}
                        <td className="small">{name === 'baseline' ? 'Default for every other country' : countries.filter(([, v]) => v === name).map(([cc]) => cc).join(', ') || <span className="muted">None</span>}</td>
                        <td className="right"><button className="btn sm ghost" disabled={forming} onClick={() => loadProfile(name)}>Change</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="form-sec" style={{ padding: "20px 0 0", borderTop: "1px solid var(--line)", borderBottom: 0 }}>
              <div><h3>Assign a country</h3><p className="small muted">Authorities in a country file under its profile.</p></div>
              <div className="stack">
                <div className="grid2">
                  <Field label="Country" htmlFor="ac"><CountrySelect id="ac" value={country} onChange={setCountry} /></Field>
                  <Field label="Profile" htmlFor="ap" help={country ? <>Currently <span className="mono">{rules.data?.countries[country] ?? 'baseline'}</span></> : undefined}>
                    <select id="ap" className="in" value={countryProfile} onChange={(e) => setCountryProfile(e.target.value)}>
                      <option value="">Choose</option>
                      {Object.keys(profiles).map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </Field>
                </div>
                <div><button className="btn sec" disabled={forming || assign.busy || !country || !countryProfile} onClick={() => assign.run()}>{assign.busy && <Spinner />}{country ? <>Propose for <Country code={country} /></> : 'Propose for country'}</button></div>
                <ErrorNote error={assign.error} />
              </div>
            </div>
          </div>
        )}

        {tab === 'proposals' && (
          <>
            <div className="toolbar">
              <span className="grow small muted">Approved proposals can be executed by anyone once the timelock ends. A share refresh keeps the auditor key the same; every custodian node must be online when it executes so they can reshare.</span>
              <button className="btn sm sec" disabled={forming || refresh.busy} onClick={() => refresh.run()} title="Re-randomize key shares without changing the auditor key">{refresh.busy ? <Spinner /> : <Icon name="refresh" size={14} />}Propose a share refresh</button>
            </div>
            {inFlight.some((p) => {
              const queued = (p.action as [string])[0] === 'AccreditRequester' && p.status === 'queued';
              return queued && (p.executableAt ?? Infinity) > now;
            }) && (
              <div style={{ padding: '0 20px 12px' }}>
                <Note tone="info" title="Accreditation waiting">
                  Proposal #{inFlight.find((p) => (p.action as [string])[0] === 'AccreditRequester' && p.status === 'queued' && (p.executableAt ?? Infinity) > now)!.id} is approved.
                  Execute it from this table when the waiting period ends.
                </Note>
              </div>
            )}
            <div style={{ padding: '0 20px' }}><ErrorNote error={refresh.error ?? act.error} /></div>
            {proposals.isLoading ? <Loading /> : !all.length ? <Empty icon="inbox" title="No proposals yet" /> : (
              <div className="scroll-x">
                <table className="t">
                  <thead><tr><th>Proposal</th><th>Action</th><th>Custodians</th><th>Status</th><th className="right">Actions</th></tr></thead>
                  <tbody>
                    {all.map((p) => {
                      const yes = p.votes.filter((v) => v.approve).length;
                      const executable = p.status === 'queued' && (p.executableAt ?? Infinity) <= now;
                      return (
                        <tr key={p.id}>
                          <th>#{p.id}<span className="sub" title={dateTime(p.createdAt)}>{ago(p.createdAt)}</span></th>
                          <td>{proposalTitle(p.action, names)}</td>
                          <td><Quorum yes={yes} no={p.votes.length - yes} /></td>
                          <td><ProposalTag status={p.status} />{p.status === 'queued' && p.executableAt && <span className="sub">{executable ? 'Timelock over' : `from ${unixDateTime(p.executableAt)}`}</span>}</td>
                          <td className="right nowrap">
                            <span className="row-s" style={{ justifyContent: 'flex-end' }}>
                              {(p.status === 'open' || p.status === 'queued') && <button className="btn sm ghost" disabled={act.busy} onClick={() => setConfirm({ p, op: 'cancel' })}>Withdraw</button>}
                              {executable && <button className="btn sm pri" disabled={act.busy} onClick={() => setConfirm({ p, op: 'execute' })}>Execute</button>}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {editing && (
        <Dialog
          title={profiles[profileName] ? `Change profile ${profileName}` : 'Propose a scope profile'}
          sub="Opens a proposal. It takes effect once two custodians approve and the timelock ends."
          icon="scale"
          wide
          onClose={() => setEditing(false)}
          footer={<><button className="btn sec" onClick={() => setEditing(false)}>Cancel</button><button className="btn pri" disabled={setProfile.busy || !/^[a-z][a-z0-9_]{0,31}$/.test(profileName) || !Object.values(ruleIn).some((r) => r.on)} onClick={() => setProfile.run()}>{setProfile.busy && <Spinner />}Propose profile</button></>}
        >
          <Field label="Profile name" htmlFor="pname" help="Lowercase letters, digits and underscores, e.g. eu_strict.">
            <input id="pname" className="in mono" value={profileName} onChange={(e) => setProfileName(e.target.value.toLowerCase())} pattern="[a-z][a-z0-9_]{0,31}" style={{ maxWidth: 280 }} />
          </Field>
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>Authority kind</th><th>May file</th>{RULE_COLS.map(([f, l, u]) => <th key={f}>{l} ({u})</th>)}</tr></thead>
              <tbody>
                {Object.entries(ruleIn).map(([k, r]) => (
                  <tr key={k}>
                    <th>{KIND_LABEL[k as keyof typeof KIND_LABEL]}</th>
                    <td><input type="checkbox" checked={r.on} onChange={(e) => setRuleIn({ ...ruleIn, [k]: { ...r, on: e.target.checked } })} aria-label={`${KIND_LABEL[k as keyof typeof KIND_LABEL]} may file`} /></td>
                    {RULE_COLS.map(([f]) => (
                      <td key={f}><input type="number" className="in" style={{ maxWidth: 110 }} disabled={!r.on} min={f === 'max_embargo_days' ? 0 : 1} value={r[f]} onChange={(e) => setRuleIn({ ...ruleIn, [k]: { ...r, [f]: Number(e.target.value) } })} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ErrorNote error={setProfile.error} />
        </Dialog>
      )}

      {confirm && (
        <Dialog
          title={confirm.op === 'execute' ? `Execute proposal #${confirm.p.id}?` : `Withdraw proposal #${confirm.p.id}?`}
          sub={proposalTitle(confirm.p.action, names)}
          icon={confirm.op === 'execute' ? 'check' : 'x'}
          tone={confirm.op === 'execute' ? 'brand' : 'bad'}
          onClose={() => setConfirm(null)}
          footer={<><button className="btn sec" onClick={() => setConfirm(null)}>Cancel</button><button className={`btn ${confirm.op === 'execute' ? 'pri' : 'dng-solid'}`} disabled={act.busy} onClick={() => act.run(confirm.p, confirm.op)}>{act.busy && <Spinner />}{confirm.op === 'execute' ? 'Execute now' : 'Withdraw proposal'}</button></>}
        >
          <span className="small muted">{confirm.op === 'execute' ? 'The change takes effect on-chain immediately and appears on the public log.' : 'The proposal is closed. Votes already cast stay on the public log.'}</span>
          <ErrorNote error={act.error} />
        </Dialog>
      )}
    </div>
  );
}
