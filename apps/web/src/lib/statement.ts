import type { StatementRecord } from './types';

function cell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(records: StatementRecord[], header: string[] = []): string {
  const lines = [
    ...header.map((h) => `# ${h}`),
    ['date', 'direction', 'counterparty', 'amount_usdc', 'memo', 'transaction'].join(','),
    ...records.map((r) => [r.at, r.direction, r.counterparty, r.direction === 'in' ? r.amount : -r.amount, r.memo ?? '', r.tx].map(cell).join(',')),
  ];
  return lines.join('\n') + '\n';
}

export function download(filename: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function totals(records: StatementRecord[]) {
  let inn = 0;
  let out = 0;
  for (const r of records) {
    if (r.direction === 'in') inn += r.amount;
    else out += r.amount;
  }
  return { in: inn, out, net: inn - out };
}
