/** Plain-language lines for what the contracts record. */
import type { LogEntry, Proposal } from './queries';
import { countryName, theCountry } from './countries';
import { periodOf, short, unixDate, unixDateTime } from './format';
import { shownOrgName } from './names';
import type { ScopeRule } from './scope';

const org = (name: unknown) => shownOrgName(s(name));

export const KIND_NAMES = ['Tax authority', 'Financial regulator', 'Court', 'Law enforcement'];
const s = (v: unknown) => String(v ?? '');
const a = (v: unknown) => short(s(v), 5, 4);
/** Base units (7 decimals) to whole USDC. */
const usdc = (v: unknown) => (Number(v) / 1e7).toLocaleString('en-GB', { maximumFractionDigits: 2 });
const days = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'day' : 'days'}`;

export type Area = 'warrant' | 'council' | 'rules' | 'authority' | 'account';

export function describe(e: LogEntry, names: Map<string, string>): { area: Area; title: string; detail?: string } {
  const f = e.fields;
  const who = (v: unknown) => names.get(s(v)) ?? a(v);
  switch (e.name) {
    case 'custodian_seated': return { area: 'council', title: `${org(f.name)} took custodian seat ${s(f.seat)}`, detail: f.independent ? 'Independent of the operator' : 'Run by the operator' };
    case 'seat_accepted': return { area: 'council', title: `Custodian ${s(f.seat)} accepted its seat` };
    case 'key_share_posted': return { area: 'council', title: `Custodian ${s(f.seat)} published its part of the disclosure key`, detail: `Key version ${s(f.epoch)}` };
    case 'network_activated': return { area: 'council', title: 'All three custodians are in place', detail: 'They made the disclosure key together. No one holds all of it' };
    case 'council_carried_over': return { area: 'council', title: 'The council moved to a new registry contract', detail: `Same three custodians and the same disclosure key, carried over from ${a(f.predecessor)}` };
    case 'seat_carried_over': return { area: 'council', title: `${org(f.name)} keeps custodian seat ${s(f.seat)}`, detail: `${f.independent ? 'Independent of the operator' : 'Run by the operator'}. Its part of the key is unchanged (version ${s(f.epoch)})` };
    case 'resharing_started': return { area: 'council', title: 'Custodians began splitting the key again', detail: `Key version ${s(f.epoch)}` };
    case 'shares_refreshed': return { area: 'council', title: 'Each custodian has a new key share', detail: `Key version ${s(f.epoch)}. The disclosure key itself did not change` };
    case 'proposal_created': return { area: 'council', title: `Proposal #${s(f.id)} opened`, detail: proposalTitle(f.action, names) };
    case 'proposal_voted': return { area: 'council', title: `Custodian ${s(f.seat)} ${f.approve ? 'approved' : 'refused'} proposal #${s(f.id)}`, detail: s(f.note) || undefined };
    case 'nomination_accepted': return { area: 'council', title: `The nominated custodian accepted proposal #${s(f.id)}` };
    case 'proposal_queued': return { area: 'council', title: `Proposal #${s(f.id)} passed`, detail: `It can take effect from ${unixDate(Number(f.executable_at))}` };
    case 'proposal_executed': return { area: 'council', title: `Proposal #${s(f.id)} took effect` };
    case 'proposal_rejected': return { area: 'council', title: `Proposal #${s(f.id)} was voted down` };
    case 'proposal_cancelled': return { area: 'council', title: `Proposal #${s(f.id)} was withdrawn` };
    case 'profile_set': return { area: 'rules', title: `The “${s(f.name)}” rule set was changed` };
    case 'country_assigned': return { area: 'rules', title: `${countryName(s(f.country))} now uses the “${s(f.profile)}” rule set` };
    case 'requester_accredited': return { area: 'authority', title: `${org(f.name)} was approved to file warrants`, detail: `${KIND_NAMES[Number(f.kind)] ?? 'Authority'}, ${countryName(s(f.country))}` };
    case 'requester_carried_over': return { area: 'authority', title: `${org(f.name)} keeps its approval to file warrants`, detail: `${KIND_NAMES[Number(f.kind)] ?? 'Authority'}, ${countryName(s(f.country))}. Approved by the custodians on ${unixDate(Number(f.accredited_at))}, carried over from the earlier registry` };
    case 'requester_suspended': return { area: 'authority', title: `${who(f.requester)} was suspended`, detail: s(f.reason) };
    case 'warrant_filed': {
      const p = periodOf({ from: Number(f.from), to: Number(f.to) });
      const named = Array.isArray(f.subject) && f.subject[0] === 'Named';
      return { area: 'warrant', title: `${who(f.requester)} filed warrant #${s(f.id)}`, detail: `For ${named ? `account ${a((f.subject as unknown[])[1])}` : 'an account that is hidden for now'}, ${p.from} to ${p.to}` };
    }
    case 'warrant_refused': return { area: 'warrant', title: `A filing by ${who(f.requester)} was turned away`, detail: REFUSAL_REASONS[Number(f.code)] };
    case 'warrant_voted': return { area: 'warrant', title: `Custodian ${s(f.seat)} ${f.approve ? 'approved' : 'refused'} warrant #${s(f.id)}`, detail: s(f.note) || undefined };
    case 'warrant_approved': return { area: 'warrant', title: `Warrant #${s(f.id)} was approved`, detail: `The records can be opened until ${unixDate(Number(f.expires_at))}` };
    case 'warrant_rejected': return { area: 'warrant', title: `Warrant #${s(f.id)} was refused by the custodians` };
    case 'warrant_withdrawn': return { area: 'warrant', title: `Warrant #${s(f.id)} was withdrawn by the authority` };
    case 'disclosure_attested': return { area: 'warrant', title: `Custodian ${s(f.seat)} supplied its part for warrant #${s(f.id)}`, detail: `${s(f.event_count)} payments in the period` };
    case 'warrant_disclosed': return { area: 'warrant', title: `The records for warrant #${s(f.id)} were opened`, detail: `${s(f.event_count)} payments in the period` };
    case 'subject_revealed': return { area: 'warrant', title: `The account in warrant #${s(f.id)} is no longer hidden`, detail: `Account ${a(f.subject)}` };
    case 'jurisdiction_violation': return { area: 'warrant', title: `Warrant #${s(f.id)} was filed outside the authority’s country`, detail: `Authority in ${theCountry(s(f.requester_country))}, account in ${theCountry(s(f.subject_country))}` };
    case 'node_refusal': return { area: 'warrant', title: `Custodian ${s(f.seat)}’s node refused to open records`, detail: s(f.note) || undefined };
    case 'account_verified': return { area: 'account', title: `Account ${a(f.account)} was verified`, detail: `${Number(f.kind) === 1 ? 'Business' : 'Person'}, ${countryName(s(f.country))}` };
    case 'verification_revoked': return { area: 'account', title: `The verification of account ${a(f.account)} was removed`, detail: s(f.reason) };
    case 'account_denied': return { area: 'account', title: `Account ${a(f.account)} was blocked`, detail: s(f.reason) };
    case 'account_undenied': return { area: 'account', title: `Account ${a(f.account)} was unblocked`, detail: s(f.reason) };
    case 'limits_changed': return { area: 'rules', title: 'The monthly limits were changed', detail: `Basic verification: ${usdc(f.basic_monthly)} USDC a month in and the same out. Full verification: ${f.full_monthly == null ? 'no limit' : `${usdc(f.full_monthly)} USDC`}` };
    case 'auditor_registered': return { area: 'council', title: 'The disclosure key was put on record', detail: 'Every payment amount is also encrypted to it, so that approved warrants can be answered' };
    default: return { area: 'rules', title: e.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) };
  }
}

/** Why the network turns a filing away, by the contract's code. */
export const REFUSAL_REASONS: Record<number, string> = {
  1: 'The authority is not approved to file',
  2: 'The authority is suspended',
  3: 'The account was not verified (a rule of earlier contracts)',
  4: 'The account was verified in another country',
  5: 'This kind of authority may not file in that country',
  6: 'The dates are not valid. They must end no later than today',
  7: 'The period is longer than the rules allow',
  8: 'The delay in telling the holder is longer than the rules allow',
  9: 'Only a warrant with a hidden account may delay telling the holder',
  10: 'A warrant with a hidden account must say when the holder is told',
  11: 'No legal document was attached',
  12: 'The three custodians are not in place yet',
};

// ---------------------------------------------------------------- proposals

/** A proposal's action as archived: `["AccreditRequester", account, app]`, `["SetProfile", name, rules]`, … */
export function actionParts(action: unknown): [string, unknown[]] {
  if (Array.isArray(action)) return [s(action[0]), action.slice(1)];
  const u = action as { tag?: string; values?: unknown[] };
  return [s(u?.tag), u?.values ?? []];
}

type Fields = Record<string, unknown>;

export function proposalTitle(action: unknown, names = new Map<string, string>()): string {
  const [tag, v] = actionParts(action);
  const n = (v[0] ?? {}) as Fields;
  switch (tag) {
    case 'AccreditRequester': return `Approve ${org(((v[1] ?? {}) as Fields).name)} to file warrants`;
    case 'SetProfile': return `Change the “${s(v[0])}” rule set`;
    case 'AssignCountry': return `Use the “${s(v[1])}” rule set in ${theCountry(s(v[0]))}`;
    case 'ReplaceCustodian': return `Give custodian seat ${s(n.seat)} to ${n.name ? org(n.name) : (names.get(s(n.account)) ?? a(n.account))}`;
    case 'RefreshShares': return 'Refresh the key shares';
    default: return tag || 'Proposal';
  }
}

export const ruleSentence = (r: ScopeRule) => `up to ${days(r.max_window_days)}, ${r.max_embargo_days ? `notice can be delayed up to ${days(r.max_embargo_days)}` : 'notice cannot be delayed'}, an approval lasts ${days(r.expiry_days)}`;

/** What would change for people if a proposal passed. */
export function proposalMeaning(action: unknown, seats: { seat: number; custodian: { name: string } | null }[] = []): string[] {
  const [tag, v] = actionParts(action);
  switch (tag) {
    case 'AccreditRequester': {
      const app = (v[1] ?? {}) as Fields;
      const where = theCountry(s(app.country));
      return [`If it passes, this ${(KIND_NAMES[Number(app.kind)] ?? 'authority').toLowerCase()} in ${where} can file warrants about accounts verified in ${where}, and about accounts that are not verified.`];
    }
    case 'SetProfile': {
      const rules = (v[1] ?? {}) as Record<string, ScopeRule>;
      return KIND_NAMES.map((k, i) => (rules[String(i)] ? `${k}: ${ruleSentence(rules[String(i)])}.` : `${k}: cannot file.`));
    }
    case 'AssignCountry': return [`Authorities in ${theCountry(s(v[0]))} would follow the “${s(v[1])}” limits from then on.`];
    case 'ReplaceCustodian': {
      const n = (v[0] ?? {}) as Fields;
      const now = seats.find((x) => x.seat === Number(n.seat))?.custodian?.name;
      const shown = now ? shownOrgName(now) : undefined;
      return [`${shown && now !== s(n.name) ? `${shown} would leave the council. ` : ''}The key is then split again between the new three. ${n.independent ? 'The new custodian is independent of the operator.' : 'The new custodian is run by the operator.'}`];
    }
    case 'RefreshShares': return ['Each custodian gets a new key share, so an old one is useless. Balances and the disclosure key stay the same.'];
    default: return [];
  }
}

export type ProposalStage = 'vote' | 'wait' | 'ready' | 'done' | 'no' | 'back';

export function proposalStage(p: Proposal): { stage: ProposalStage; label: string; tone: 'warn' | 'info' | 'ok' | 'mut' | 'bad'; when?: string } {
  switch (p.status) {
    case 'open': return { stage: 'vote', label: 'Voting', tone: 'warn' };
    case 'queued': return (p.executableAt ?? Infinity) * 1000 <= Date.now()
      ? { stage: 'ready', label: 'Ready to apply', tone: 'ok', when: 'It passed and the waiting period is over' }
      : { stage: 'wait', label: 'Waiting period', tone: 'info', when: `It passed. It can take effect from ${unixDateTime(p.executableAt!)}` };
    case 'executed': return { stage: 'done', label: 'In effect', tone: 'mut' };
    case 'rejected': return { stage: 'no', label: 'Voted down', tone: 'bad' };
    case 'cancelled': return { stage: 'back', label: 'Withdrawn', tone: 'mut' };
  }
}
