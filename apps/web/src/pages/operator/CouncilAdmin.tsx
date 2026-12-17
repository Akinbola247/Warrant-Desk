import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { countryName } from '../../lib/countries';
import { proposalMeaning, proposalStage, proposalTitle } from '../../lib/describe';
import { plural } from '../../lib/format';
import { useNames } from '../../lib/names';
import { type Proposal, type Seat, useCouncil, useProposals, useRules } from '../../lib/queries';
import type { ScopeRule } from '../../lib/scope';
import { useOrgContext } from '../../lib/useOrg';
import { useTab } from '../../lib/useTab';
import { Await, Btn, Check, Checks, CountryField, Dialog, Empty, ErrorNote, Head, Note, Sec, SelectField, Table, Tabs, Tag, Term, TextField, TxLink, onSubmit, useAction } from '../../ui/kit';
import { ProposalCard } from '../../ui/proposal';
import { RuleTable } from '../../ui/rules';
import { NotFound } from '../../ui/shell';
import { KIND_LABEL } from '../../ui/warrant';
import { type OnChain, useOpOrgs } from './api';

const KINDS = ['tax_authority', 'financial_regulator', 'court', 'law_enforcement'] as const;
type RuleForm = Record<(typeof KINDS)[number], { on: boolean; window: string; delay: string; expiry: string }>;
const START: RuleForm = {
  tax_authority: { on: true, window: '366', delay: '0', expiry: '30' },
  financial_regulator: { on: true, window: '366', delay: '90', expiry: '30' },
  court: { on: true, window: '1830', delay: '180', expiry: '60' },
  law_enforcement: { on: false, window: '180', delay: '90', expiry: '14' },
};
type Profiles = Record<string, Record<string, ScopeRule>>;
type Open = { kind: 'seat'; seat: Seat } | { kind: 'refresh' } | { kind: 'rule'; name: string | null } | { kind: 'country' } | { kind: 'apply' | 'withdraw'; p: Proposal } | null;

interface DialogProps { onClose: () => void; done: (r: OnChain) => Promise<void>; waitText: string }

function SeatDialog({ seat, forming, onClose, done, waitText }: DialogProps & { seat: Seat; forming: boolean }) {
  const orgs = useOpOrgs().data?.organizations.filter((o) => o.kind === 'custodian') ?? [];
  const seats = useCouncil().data?.seats ?? [];
  const taken = new Set(seats.map((s) => s.custodian?.account));
  const problem = (o: (typeof orgs)[number]) => (!o.account ? 'has not created its account' : !o.node_address ? 'has not switched on its node' : o.node_seat && o.node_seat !== seat.seat ? `its node was prepared for seat ${o.node_seat}` : taken.has(o.account) ? 'already has a seat' : undefined);
  const ready = orgs.filter((o) => !problem(o));
  const others = orgs.filter(problem);
  const [picked, setOrg] = useState('');
  const org = picked || (ready.length === 1 ? ready[0].id : '');
  const [indep, setIndep] = useState('yes');
  const act = useAction(async () => {
    const body = { seat: seat.seat, orgId: org, independent: indep === 'yes' };
    await done(await (forming ? api<OnChain>('/operator/custodians/seat', body) : api<OnChain>('/operator/proposals', { type: 'replaceCustodian', ...body })));
    onClose();
  });
  const after = seats.filter((s) => s.seat !== seat.seat && s.custodian && !s.custodian.independent).length + (indep === 'yes' ? 0 : 1);
  return (
    <Dialog
      title={forming ? `${seat.custodian ? 'Change' : 'Fill'} seat ${seat.seat}` : `Propose a replacement for seat ${seat.seat}`} onClose={onClose} busy={act.busy}
      footer={<><Btn onClick={onClose} disabled={act.busy}>Cancel</Btn><Btn kind="pri" submit="seat" busy={act.busy} disabled={!org || after > 1}>{forming ? 'Fill the seat' : 'Open the proposal'}</Btn></>}
    >
      <form id="seat" onSubmit={onSubmit(() => org && after <= 1 && act.run())}>
        {ready.length ? <SelectField label="Custodian" help="Only custodians with an account and a working node for this seat are listed." placeholder="Choose a custodian" value={org} onChange={setOrg} options={ready.map((o) => [o.id, o.legal_name])} />
          : <Note tone="warn" title="No custodian is ready for this seat">Add one under Organizations. It has to create its account and switch on its node first.</Note>}
        {others.length > 0 && <ul className="dots-l">{others.map((o) => <li key={o.id}>{o.legal_name}: {problem(o)}</li>)}</ul>}
        <SelectField label="Independent of Warrant Desk?" value={indep} onChange={setIndep} options={[['yes', 'Yes, independent'], ['no', 'No, run by the operator']]} error={after > 1 ? 'At least two of the three must be independent.' : undefined} />
        {forming ? <Note tone="info" title="This happens now">The seat is live as soon as you confirm. There is nothing for them to accept.</Note> : <Note tone="info" title="This opens a vote">Two of three custodians must approve and the new custodian must accept the seat. {waitText} The key is then split again between the new three.</Note>}
        <ErrorNote error={act.error} />
      </form>
    </Dialog>
  );
}

function RuleDialog({ name: fixed, profiles, onClose, done, waitText }: DialogProps & { name: string | null; profiles: Profiles }) {
  const now = fixed ? profiles[fixed] : undefined;
  const [name, setName] = useState(fixed ?? (profiles.baseline ? '' : 'baseline'));
  const [f, setF] = useState<RuleForm>(() => (now ? (Object.fromEntries(KINDS.map((k, i) => { const r = now[String(i)]; return [k, r ? { on: true, window: String(r.max_window_days), delay: String(r.max_embargo_days), expiry: String(r.expiry_days) } : { ...START[k], on: false }]; })) as RuleForm) : START));
  const [tried, setTried] = useState(false);
  const inside = (v: string, min: number, max: number) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;
  const nameOk = /^[a-z][a-z0-9_]{0,31}$/.test(name);
  const ok = nameOk && KINDS.some((k) => f[k].on) && KINDS.every((k) => !f[k].on || (inside(f[k].window, 1, 3660) && inside(f[k].delay, 0, 3660) && inside(f[k].expiry, 1, 366)));
  const act = useAction(async () => {
    const rules = Object.fromEntries(KINDS.filter((k) => f[k].on).map((k) => [k, { max_window_days: Number(f[k].window), max_embargo_days: Number(f[k].delay), expiry_days: Number(f[k].expiry) }]));
    await done(await api<OnChain>('/operator/proposals', { type: 'setProfile', name, rules }));
    onClose();
  });
  const set = (k: (typeof KINDS)[number], change: Partial<RuleForm[typeof k]>) => setF({ ...f, [k]: { ...f[k], ...change } });
  return (
    <Dialog
      side title={fixed ? 'Propose a rule change' : 'Propose a new rule set'} sub={fixed ? `${fixed === 'baseline' ? 'Baseline' : fixed} rules` : undefined} onClose={onClose} busy={act.busy}
      footer={<><Btn onClick={onClose} disabled={act.busy}>Cancel</Btn><Btn kind="pri" submit="rule" busy={act.busy}>Open the proposal</Btn></>}
    >
      <form id="rule" onSubmit={onSubmit(() => { setTried(true); if (ok) void act.run(); })}>
        {!fixed && <TextField label="Name" mono max={32} value={name} onChange={(v) => setName(v.toLowerCase())} help={profiles.baseline ? 'Lowercase letters, digits and underscores, like eu_strict.' : 'Every country without its own rules uses the one named baseline, so start with that.'} error={tried && !nameOk ? 'Start with a letter. Use lowercase letters, digits and underscores.' : undefined} />}
        {KINDS.map((k, i) => {
          const r = now?.[String(i)];
          const was = (v: number | undefined, zero = '0') => (fixed ? (r ? `Now ${v === 0 ? zero : v?.toLocaleString('en-GB')}` : 'Now cannot file') : undefined);
          return (
            <fieldset key={k}>
              <legend>{KIND_LABEL[k]}</legend>
              <Check checked={f[k].on} onChange={(on) => set(k, { on })}>Can file warrants</Check>
              {f[k].on && (
                <div className="three">
                  <TextField label="Longest period" mode="numeric" unit="days" help={was(r?.max_window_days)} value={f[k].window} onChange={(window) => set(k, { window })} error={tried && !inside(f[k].window, 1, 3660) ? '1 to 3,660' : undefined} />
                  <TextField label="Longest delayed notice" mode="numeric" unit="days" help={was(r?.max_embargo_days, '0, not allowed')} value={f[k].delay} onChange={(delay) => set(k, { delay })} error={tried && !inside(f[k].delay, 0, 3660) ? '0 to 3,660' : undefined} />
                  <TextField label="Approval lasts" mode="numeric" unit="days" help={was(r?.expiry_days)} value={f[k].expiry} onChange={(expiry) => set(k, { expiry })} error={tried && !inside(f[k].expiry, 1, 366) ? '1 to 366' : undefined} />
                </div>
              )}
            </fieldset>
          );
        })}
        {tried && !KINDS.some((k) => f[k].on) && <p className="fe" role="alert">At least one kind of authority must be able to file.</p>}
        <Note tone="info" title="This opens a vote">Two of three custodians must approve. {waitText} Warrants already filed keep the old rules.</Note>
        <ErrorNote error={act.error} />
      </form>
    </Dialog>
  );
}

function CountryDialog({ profiles, countries, onClose, done, waitText }: DialogProps & { profiles: Profiles; countries: Record<string, string> }) {
  const [country, setCountry] = useState('');
  const [profile, setProfile] = useState('');
  const now = country ? countries[country] ?? 'baseline' : '';
  const act = useAction(async () => {
    await done(await api<OnChain>('/operator/proposals', { type: 'assignCountry', country, profile }));
    onClose();
  });
  const same = Boolean(profile) && profile === now;
  return (
    <Dialog title="Propose rules for a country" onClose={onClose} busy={act.busy} footer={<><Btn onClick={onClose} disabled={act.busy}>Cancel</Btn><Btn kind="pri" submit="country" busy={act.busy} disabled={!country || !profile || same}>Open the proposal</Btn></>}>
      <form id="country" onSubmit={onSubmit(() => country && profile && !same && act.run())}>
        <CountryField label="Country" value={country} onChange={setCountry} help={now ? `Uses “${now}” now.` : undefined} />
        <SelectField label="Rule set" placeholder="Choose a rule set" value={profile} onChange={setProfile} options={Object.keys(profiles).map((p) => [p, p])} error={same ? 'This country already uses that rule set.' : undefined} />
        <Note tone="info" title="This opens a vote">Two of three custodians must approve. {waitText}</Note>
        <ErrorNote error={act.error} />
      </form>
    </Dialog>
  );
}

export default function CouncilAdmin() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const council = useCouncil();
  const proposals = useProposals();
  const rules = useRules();
  const names = useNames();
  const [tab, setTab] = useTab(['seats', 'rules', 'proposals'] as const, 'seats');
  const [open, setOpen] = useState<Open>(null);
  const [last, setLast] = useState<OnChain | null>(null);
  const close = () => setOpen(null);
  const done = async (r: OnChain) => {
    setLast(r);
    await Promise.all(['council', 'proposals', 'rules', 'op-orgs', 'requesters'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  const refresh = useAction(async () => {
    await done(await api<OnChain>('/operator/proposals', { type: 'refreshShares' }));
    close();
  });
  const act = useAction(async () => {
    if (open?.kind !== 'apply' && open?.kind !== 'withdraw') return;
    await done(await api<OnChain>(`/operator/proposals/${open.p.id}/${open.kind === 'apply' ? 'execute' : 'cancel'}`, {}));
    close();
  });
  if (ctx?.org.kind !== 'operator') return <NotFound />;

  const ready = proposals.data?.proposals.filter((p) => proposalStage(p).stage === 'ready').length ?? 0;
  const show = (o: Open) => { refresh.setError(null); act.setError(null); setOpen(o); };
  return (
    <>
      <Head title="Council and rules" sub="You propose. Custodians decide." />
      {last && <Note tone="ok" title={last.id !== undefined ? `Proposal #${last.id} is open` : 'Done'}>{last.id !== undefined ? 'Custodians are being emailed. ' : 'It is on the public record. '}<TxLink tx={last.tx} /></Note>}
      <Tabs value={tab} onChange={setTab} tabs={[['seats', 'Seats'], ['rules', 'Rules'], ['proposals', 'Proposals', ready]]} />
      <Await q={council} what="The council could not be loaded" lines={6}>
        {(c) => {
          const forming = c.phase === 'forming';
          const waitText = (s: number) => (s ? `Then there is a public waiting period of ${plural(Math.round(s / 86_400), 'day')}.` : 'There is no waiting period on this network.');
          const empty = c.seats.filter((s) => !s.custodian).length;
          const profiles = (rules.data?.profiles ?? {}) as Profiles;
          const countries = rules.data?.countries ?? {};
          return (
            <>
              {tab === 'seats' && (
                <>
                  {forming && <Note tone="info" title={empty ? `${plural(empty, 'seat is', 'seats are')} empty` : 'The nodes are creating the key'}>{empty ? 'While the council is forming you can fill seats directly. After that, every change needs a vote.' : 'This is automatic. All three nodes must be online.'}</Note>}
                  {c.phase === 'resharing' && <Note tone="info" title="The key is being split again">All three nodes must be online until this is done.</Note>}
                  <Table
                    cols={['Seat', 'Custodian', 'Independence', 'Status', 'Change']}
                    rows={c.seats.map((s) => ({
                      key: s.seat,
                      cells: [
                        s.seat, s.custodian ? <b>{s.custodian.name}</b> : 'Empty', s.custodian ? (s.custodian.independent ? 'Independent' : 'Run by the operator') : '',
                        !s.custodian ? '' : !s.custodian.accepted ? <Tag tone="warn">Has not accepted yet</Tag> : s.custodian.key_share ? <Tag tone="ok">Holds a key share</Tag> : <Tag tone="info">Waiting for its key share</Tag>,
                        forming ? <Btn sm kind={s.custodian ? 'sec' : 'pri'} onClick={() => show({ kind: 'seat', seat: s })}>{s.custodian ? 'Change' : 'Fill this seat'}</Btn> : <Btn sm first="propose" onClick={() => show({ kind: 'seat', seat: s })}>Propose a replacement</Btn>,
                      ],
                    }))}
                    foot="At least two of the three must be independent of Warrant Desk."
                  />
                  <Sec title="Key shares">
                    <p><Term k="refresh">Refreshing</Term> makes old shares useless. Balances and the key itself do not change.</p>
                    <Btn first="propose" disabled={c.phase !== 'active'} onClick={() => show({ kind: 'refresh' })}>Propose a refresh</Btn>
                    {forming && <p className="fine">Available once the council is complete.</p>}
                  </Sec>
                </>
              )}
              {tab === 'rules' && (
                <Await q={rules} what="The rules could not be loaded" lines={6}>
                  {() => (
                    <>
                      {forming && <Note tone="info" title="Rules can be proposed once the council is complete">Custodians vote on every rule.</Note>}
                      {Object.entries(profiles).sort(([a], [b]) => Number(b === 'baseline') - Number(a === 'baseline')).map(([name, p]) => {
                        const used = Object.keys(countries).filter((cc) => countries[cc] === name).map(countryName);
                        return (
                          <Sec key={name} title={name === 'baseline' ? 'Baseline rules' : `“${name}” rules`} sub={name === 'baseline' ? 'Used by every country that has no rules of its own.' : used.length ? `Used by ${used.join(', ')}.` : 'Not used by any country yet.'}>
                            <RuleTable rules={p} />
                            <div className="acts"><Btn disabled={forming} first="propose" onClick={() => show({ kind: 'rule', name })}>Propose a change</Btn></div>
                          </Sec>
                        );
                      })}
                      {!Object.keys(profiles).length && <Empty icon="scale" title="There are no rules yet" action={<Btn kind="pri" disabled={forming} onClick={() => show({ kind: 'rule', name: null })}>Propose the baseline rules</Btn>}>Until custodians agree on a first set, no authority can file.</Empty>}
                      {Object.keys(profiles).length > 0 && (
                        <Sec title="Countries" sub="A country follows the baseline rules until custodians give it another set.">
                          <div className="acts"><Btn disabled={forming || Object.keys(profiles).length < 2} onClick={() => show({ kind: 'country' })}>Propose rules for a country</Btn><Btn disabled={forming} onClick={() => show({ kind: 'rule', name: null })}>Propose a new rule set</Btn></div>
                          {Object.keys(profiles).length < 2 && <p className="fine">There is only one rule set, so every country uses it. Propose a new set first.</p>}
                        </Sec>
                      )}
                    </>
                  )}
                </Await>
              )}
              {tab === 'proposals' && (
                <Await q={proposals} what="The proposals could not be loaded" lines={6}>
                  {({ proposals: list }) => {
                    const order = { ready: 0, vote: 1, wait: 2, done: 3, no: 3, back: 3 };
                    const all = [...list].sort((a, b) => order[proposalStage(a).stage] - order[proposalStage(b).stage] || b.id - a.id);
                    return all.length ? all.map((p) => (
                      <ProposalCard key={p.id} p={p} council={c}>
                        {(p.status === 'open' || p.status === 'queued') && <div className="acts">{proposalStage(p).stage === 'ready' && <Btn kind="pri" first="apply" onClick={() => show({ kind: 'apply', p })}>Apply this change</Btn>}<Btn onClick={() => show({ kind: 'withdraw', p })}>Withdraw</Btn></div>}
                      </ProposalCard>
                    )) : <Empty icon="edit" title="No proposals yet">Changes you propose to seats, rules and approved authorities appear here.</Empty>;
                  }}
                </Await>
              )}

              {open?.kind === 'seat' && <SeatDialog seat={open.seat} forming={forming} onClose={close} done={done} waitText={waitText(c.delays.custodianChange)} />}
              {open?.kind === 'rule' && <RuleDialog name={open.name} profiles={profiles} onClose={close} done={done} waitText={waitText(c.delays.scopeChange)} />}
              {open?.kind === 'country' && <CountryDialog profiles={profiles} countries={countries} onClose={close} done={done} waitText={waitText(c.delays.scopeChange)} />}
              {open?.kind === 'refresh' && (
                <Dialog title="Propose refreshing the key shares" onClose={close} busy={refresh.busy} footer={<><Btn onClick={close} disabled={refresh.busy}>Cancel</Btn><Btn kind="pri" busy={refresh.busy} onClick={() => refresh.run()}>Open the proposal</Btn></>}>
                  <Checks items={[['ok', 'Each custodian gets a new share', 'Any old copy stops working.'], ['ok', 'Two of three custodians must approve'], ['ok', 'Nothing changes for account holders'], ['warn', 'All three nodes must be online when you apply it']]} />
                  <ErrorNote error={refresh.error} />
                </Dialog>
              )}
              {open?.kind === 'apply' && (
                <Dialog title={`Apply proposal #${open.p.id}?`} onClose={close} busy={act.busy} footer={<><Btn onClick={close} disabled={act.busy}>Not yet</Btn><Btn kind="pri" busy={act.busy} onClick={() => act.run()}>Apply</Btn></>}>
                  <p><b>{proposalTitle(open.p.action, names)}</b></p>
                  {proposalMeaning(open.p.action, c.seats).map((m) => <p key={m}>{m}</p>)}
                  <Note tone="warn" title="This takes effect now">To undo it you would open a new proposal, with a new vote.</Note>
                  <ErrorNote error={act.error} />
                </Dialog>
              )}
              {open?.kind === 'withdraw' && (
                <Dialog title={`Withdraw proposal #${open.p.id}?`} onClose={close} busy={act.busy} footer={<><Btn onClick={close} disabled={act.busy}>Keep it</Btn><Btn kind="dng" busy={act.busy} onClick={() => act.run()}>Withdraw</Btn></>}>
                  <p>It will not take effect. The proposal and its votes stay on the public record.</p>
                  <ErrorNote error={act.error} />
                </Dialog>
              )}
            </>
          );
        }}
      </Await>
    </>
  );
}
