import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import type { WalletState } from '@warrant-desk/sdk';
import { useCouncil, useDenyList, useOrg } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { loadWallet, send, walletKeys } from '../../lib/wallet';
import { parseUsdc, usdc } from '../../lib/format';
import { Banner, Empty, ErrorNote, Icon, Lifecycle, Loading, PageHead, Spinner, Stat, Tag, TxLink, useAction } from '../../ui/kit';

interface Line {
  n: number;
  to: string;
  amount: bigint | null;
  reference: string;
  problem?: string;
  status: 'ready' | 'paying' | 'paid' | 'failed';
  tx?: string;
  error?: string;
}

function parse(text: string): Line[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^address\s*,/i.test(l))
    .map((l, i) => {
      const [to = '', amt = '', ...rest] = l.split(',').map((x) => x.trim());
      let amount: bigint | null = null;
      let problem: string | undefined;
      try {
        amount = parseUsdc(amt);
        if (amount <= 0n) problem = 'Amount must be positive';
      } catch {
        problem = 'Amount is not a number';
      }
      if (!StrKey.isValidContract(to) && !StrKey.isValidEd25519PublicKey(to)) problem = 'Not a Stellar address';
      return { n: i + 1, to, amount, reference: rest.join(',').slice(0, 64), problem, status: 'ready' as const };
    });
}

/**
 * Pays a list of people from the organization's confidential balance. Each
 * payment is its own proof and passkey confirmation; amounts stay hidden.
 */
export default function Payroll() {
  const ctx = useOrgContext();
  const detail = useOrg(ctx?.org.id ?? '');
  const council = useCouncil();
  const deny = useDenyList();
  const [text, setText] = useState('');
  const [lines, setLines] = useState<Line[] | null>(null);
  const [current, setCurrent] = useState<string>('');
  const parsed = useMemo(() => (text.trim() ? parse(text) : []), [text]);
  const denied = new Set(deny.data?.accounts.map((a) => a.account) ?? []);
  const reviewed = parsed.map((l) => (!l.problem && denied.has(l.to) ? { ...l, problem: 'On the deny list' } : l));
  const total = parsed.reduce((s, l) => s + (l.amount ?? 0n), 0n);

  const run = useAction(async () => {
    const account = ctx!.account!;
    const k = await walletKeys(account);
    let state: WalletState = (await loadWallet(account.address, k)).state;
    if (state.spend.v < total) throw new Error(`the spendable balance is ${usdc(state.spend.v)}, less than the ${usdc(total)} this run needs`);
    const out: Line[] = parsed.map((l) => ({ ...l }));
    setLines(out);
    for (const l of out) {
      l.status = 'paying';
      setLines([...out]);
      try {
        const r = await send(account, state, l.to, l.amount!, council.data!.auditorKey!, (s) => setCurrent(`Payment ${l.n} of ${out.length}: ${s}`));
        state = r.next;
        Object.assign(l, { status: 'paid', tx: r.hash });
      } catch (e) {
        Object.assign(l, { status: 'failed', error: (e as Error).message });
      }
      setLines([...out]);
    }
    setCurrent('');
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (detail.isLoading) return <Loading />;
  const verified = detail.data?.verification.status === 'approved';
  const invalid = reviewed.filter((l) => l.problem);
  const ownDenial = ctx.account ? deny.data?.accounts.find((a) => a.account === ctx.account!.address) : undefined;
  const blocked = !ctx.account
    ? 'The organization has no account yet.'
    : ownDenial
      ? `${ownDenial.reason} Confidential payments are refused until this account is removed from the deny list.`
      : !ctx.canSign
      ? 'You can’t sign for the organization’s account yet. The officer who created it can give you access on the organization page.'
      : !verified
        ? 'The organization must complete business verification first.'
        : !council.data?.auditorKey
          ? 'Payments open once the custodian council is active.'
          : null;
  const rows = lines ?? reviewed;
  const paid = lines?.filter((l) => l.status === 'paid').length ?? 0;
  const failed = lines?.filter((l) => l.status === 'failed').length ?? 0;
  const finished = Boolean(lines) && !run.busy;
  const stage = !parsed.length ? 0 : !lines ? 1 : run.busy ? 2 : 3;

  const download = () => {
    const csv = ['address,amount_usdc,reference,status,transaction', ...(lines ?? []).map((l) => [l.to, l.amount === null ? '' : (Number(l.amount) / 1e7).toFixed(7), l.reference, l.status, l.tx ?? ''].join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'payroll-run.csv';
    a.click();
  };

  return (
    <div className="stack-l">
      <PageHead title="Payroll" sub="Pay a list of people in confidential USDC. Each recipient sees only their own payment; the chain shows only that payments happened." />
      {blocked && <Banner tone={ownDenial ? 'bad' : 'warn'} icon={ownDenial ? 'ban' : 'alert'} title={ownDenial ? 'This account is on the deny list' : 'You cannot pay yet'} action={ownDenial ? <Link className="btn sm sec" to="/public/deny-list">Public deny list</Link> : !ctx.account || !verified ? <Link className="btn sm sec" to={`/org/${ctx.org.id}`}>Organization settings</Link> : undefined}>{blocked}</Banner>}

      <section className="card card-p">
        <Lifecycle
          steps={[
            { label: 'Upload', detail: 'CSV or paste', state: stage > 0 ? 'done' : 'now' },
            { label: 'Review', detail: invalid.length ? `${invalid.length} to fix` : parsed.length ? `${parsed.length} payments` : 'Check every line', state: stage > 1 ? 'done' : stage === 1 ? (invalid.length ? 'stop' : 'now') : 'todo' },
            { label: 'Pay', detail: 'One passkey confirmation each', state: stage > 2 ? 'done' : stage === 2 ? 'now' : 'todo' },
            { label: 'Done', detail: finished ? `${paid} paid${failed ? ` · ${failed} failed` : ''}` : 'Download the results', state: finished ? (failed ? 'stop' : 'done') : 'todo' },
          ]}
        />
      </section>

      <div className="split">
        <section className="card">
          <div className="card-h"><div className="grow"><h3>Payments</h3><p>One per line: address, amount in USDC, reference. A header line starting with “address” is ignored.</p></div></div>
          <div className="card-b stack">
            <textarea
              id="csv"
              aria-label="Payments"
              className="in mono"
              style={{ minHeight: 180 }}
              value={text}
              onChange={(e) => { setText(e.target.value); setLines(null); }}
              placeholder={'address,amount,reference\nCB…,2500.00,December salary'}
              disabled={run.busy}
            />
            <label className="btn sec" style={{ alignSelf: 'flex-start' }}>
              <Icon name="upload" size={15} />Upload CSV
              <input
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) { setText(await f.text()); setLines(null); }
                }}
              />
            </label>
          </div>
        </section>

        <aside className="card sticky">
          <div className="card-h"><h3>Summary</h3></div>
          <div className="card-b stack">
            <div className="stats" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <Stat label="Payments" value={parsed.length} />
              <Stat label="Total" value={usdc(total)} />
            </div>
            {invalid.length > 0 && <span className="small bad-text row-s"><Icon name="alert" size={14} />{invalid.length} line{invalid.length === 1 ? '' : 's'} to fix before paying</span>}
            <button className="btn pri lg" disabled={Boolean(blocked) || !parsed.length || invalid.length > 0 || run.busy} onClick={() => run.run()}>
              {run.busy ? <Spinner /> : <Icon name="send" size={16} />}{run.busy ? 'Paying…' : parsed.length ? `Pay ${parsed.length} ${parsed.length === 1 ? 'person' : 'people'}` : 'Pay'}
            </button>
            {run.busy && <span className="small muted">{current || 'Preparing'}. Confirm each payment with your passkey.</span>}
            {finished && <button className="btn sec" onClick={download}><Icon name="download" size={15} />Download results CSV</button>}
            <ErrorNote error={run.error} />
          </div>
        </aside>
      </div>

      {rows.length > 0 && (
        <section className="card">
          <div className="card-h"><div className="grow"><h3>{lines ? 'This run' : 'Preview'}</h3></div></div>
          <div className="scroll-x">
            <table className="t">
              <thead><tr><th>#</th><th>To</th><th>Reference</th><th className="right">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.n}>
                    <td className="muted">{l.n}</td>
                    <td className="mono small">{l.to.length > 12 ? `${l.to.slice(0, 6)}…${l.to.slice(-4)}` : l.to || '—'}</td>
                    <td>{l.reference || <span className="muted">—</span>}</td>
                    <td className="right num">{l.amount === null ? '—' : usdc(l.amount)}</td>
                    <td>
                      {l.problem ? <Tag tone="bad">{l.problem}</Tag> : l.status === 'paid' ? <span className="row-s"><Tag tone="ok" icon="check">Paid</Tag><TxLink tx={l.tx} /></span> : l.status === 'failed' ? <><Tag tone="bad" icon="x">Failed</Tag><span className="sub">{l.error}</span></> : l.status === 'paying' ? <Tag tone="warn" icon="clock">Paying</Tag> : <Tag>Ready</Tag>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
