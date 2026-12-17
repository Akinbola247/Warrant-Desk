import { KIND_NAMES } from '../lib/describe';
import type { ScopeRule } from '../lib/scope';
import { Table } from './kit';

const days = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'day' : 'days'}`;

/** One rule set, as answers to the questions people ask about it. */
export function RuleTable({ rules }: { rules: unknown }) {
  const of = (i: number) => (rules && typeof rules === 'object' ? (rules as Record<string, ScopeRule>)[String(i)] : undefined);
  return (
    <Table
      cols={['Kind of authority', 'Longest period it can ask for', 'Can the holder be told later?', 'Approval lasts']}
      rows={KIND_NAMES.map((k, i) => {
        const r = of(i);
        return { key: k, cells: r ? [<b>{k}</b>, days(r.max_window_days), r.max_embargo_days ? `Up to ${days(r.max_embargo_days)}` : 'No. The holder is told at once', days(r.expiry_days)] : [<b>{k}</b>, 'Cannot file', 'Cannot file', 'Cannot file'] };
      })}
    />
  );
}
