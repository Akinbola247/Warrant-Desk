import { type ReactNode, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { fileWarrant } from '../../lib/registry';
import { scopeRule } from '../../lib/scope';
import { useCouncil, useRules } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { isoDay, sha256Hex, short } from '../../lib/format';
import { Banner, Country, Empty, ErrorNote, Field, Icon, Meter, Note, PageHead, Spinner, useAction } from '../../ui/kit';
import { AccreditationProgress, useAccreditation } from './Warrants';
import { KIND_LABEL } from '../../ui/warrant';

const KIND_INDEX = { tax_authority: 0, financial_regulator: 1, court: 2, law_enforcement: 3 } as const;

export const REFUSAL_REASONS: Record<number, string> = {
  1: 'Your authority is not accredited',
  2: 'Your authority is suspended',
  3: 'That account is not a verified Warrant Desk account',
  4: 'That account is outside your jurisdiction',
  5: 'Your kind of authority may not file in that country',
  6: 'The period is invalid (it must end no later than today)',
  7: 'The period is longer than the rules allow',
  8: 'The sealing period is longer than the rules allow',
  9: 'Only a sealed warrant may have a sealing period',
  10: 'A sealed warrant must have a sealing period',
  11: 'No legal instrument was attached',
  12: 'The network is not active yet',
};

const day = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000);

function Check({ ok, wait, children, detail }: { ok: boolean; wait?: boolean; children: ReactNode; detail?: ReactNode }) {
  const cls = ok ? 'pass' : wait ? 'wait' : 'fail';
  return (
    <li className={cls}>
      <Icon name={ok ? 'checkCircle' : wait ? 'clock' : 'xCircle'} size={16} />
      <span className="grow">{children}{detail && <span>{detail}</span>}</span>
    </li>
  );
}

export default function NewWarrant() {
  const ctx = useOrgContext();
  const nav = useNavigate();
  const qc = useQueryClient();
  const rules = useRules();
  const council = useCouncil();
  const acc = useAccreditation(ctx?.account?.address);
  const today = isoDay();
  const [subject, setSubject] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [sealed, setSealed] = useState(false);
  const [embargo, setEmbargo] = useState(30);
  const [reference, setReference] = useState('');
  const [doc, setDoc] = useState<{ name: string; size: number; hash: string } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  const rule = useMemo(
    () => (acc.requester ? scopeRule(rules.data, acc.requester.country, KIND_INDEX[acc.requester.kind]) : undefined),
    [acc.requester, rules.data],
  );

  const submit = useAction(async () => {
    setRefused(null);
    const now = Math.floor(Date.now() / 1000);
    const r = await fileWarrant(ctx!.account!, {
      subject: subject.trim(),
      sealed,
      from: day(from),
      to: Math.min(day(to) + 86400, now - 60),
      embargoDays: sealed ? embargo : 0,
      docHashHex: doc!.hash,
      reference: reference.trim(),
    });
    await qc.invalidateQueries({ queryKey: ['warrants'] });
    if (r.filed !== undefined) nav(`/org/${ctx!.org.id}/warrants/${r.filed}`);
    else {
      await qc.invalidateQueries({ queryKey: ['refusals'] });
      const list = (await qc.fetchQuery({ queryKey: ['refusals'] })) as { refusals: { id: number; code: number; byNode: boolean }[] } | undefined;
      const code = list?.refusals.find((x) => !x.byNode && x.id === r.refused)?.code;
      setRefused(code ? REFUSAL_REASONS[code] ?? `Refused (code ${code})` : 'The registry refused the filing; the reason is on the public refusals list.');
    }
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  const base = `/org/${ctx.org.id}`;
  const blocked: ReactNode = !ctx.account
    ? 'Create the organization account first.'
    : !ctx.canSign
      ? 'You can’t sign for this account yet. The officer who created it can give you access on the organization page.'
      : !acc.requester
        ? <AccreditationProgress pending={acc.pending} />
        : acc.requester.status !== 'active'
          ? 'Your authority is suspended.'
          : council.data?.phase === 'forming'
            ? 'The custodian council is still forming.'
            : null;
  const validSubject = StrKey.isValidEd25519PublicKey(subject.trim()) || StrKey.isValidContract(subject.trim());
  const windowDays = from && to ? Math.round((day(to) - day(from)) / 86400) + 1 : 0;
  const periodOk = Boolean(from && to && from <= to && to <= today && (!rule || windowDays <= rule.max_window_days));
  const sealOk = !sealed || (embargo > 0 && Boolean(rule?.max_embargo_days) && embargo <= (rule?.max_embargo_days ?? 0));
  const refOk = reference.trim().length >= 2;
  const ready = !blocked && validSubject && periodOk && doc && refOk && sealOk && Boolean(rule);
  const missing = [
    blocked ? 'Authority not ready to file (see the banner)' : null,
    !acc.loading && !Boolean(rule) && !blocked ? 'No filing rules for this country yet' : null,
    subject.trim() && !validSubject ? 'Account address is not valid' : !subject.trim() ? 'Enter the account address' : null,
    !from ? 'Set the From date' : !periodOk ? 'Fix the period (must end today or earlier, within the allowed window)' : null,
    !doc ? 'Attach the legal instrument (any PDF or file)' : null,
    !refOk ? 'Enter a reference of at least 2 characters' : null,
    sealed && !sealOk ? 'Seal days are outside what your rules allow' : null,
  ].filter(Boolean) as string[];

  return (
    <div className="stack-l">
      <PageHead
        crumb={<Link className="crumb" to={`${base}/warrants`}><Icon name="back" size={14} />Warrants</Link>}
        title="File a warrant"
        sub="The filing, the period and the hash of your legal instrument are published on Stellar. The instrument itself never leaves this device."
      />
      {blocked && <Banner tone="warn" icon="alert" title="You cannot file yet">{blocked}</Banner>}

      <form
        className="split"
        onSubmit={(e) => {
          e.preventDefault();
          submit.run();
        }}
      >
        <div className="card">
          <div className="form-sec">
            <div className="intro"><h4><span className="n">1</span>Account</h4><p>The one account this warrant covers, as named in your legal instrument.</p></div>
            <div className="stack-s">
              <Field label="Stellar address" htmlFor="subject" error={subject && !validSubject ? 'That is not a Stellar address.' : undefined} help="Starts with C (smart account) or G.">
                <input id="subject" className={`in mono${subject && !validSubject ? ' invalid' : ''}`} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="C… or G…" spellCheck={false} autoComplete="off" />
              </Field>
            </div>
          </div>

          <div className="form-sec">
            <div className="intro"><h4><span className="n">2</span>Period</h4><p>Only transactions in this window can be disclosed. It must end no later than today.</p></div>
            <div className="stack-s">
              <div className="grid2">
                <Field label="From" htmlFor="from"><input id="from" type="date" className="in" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} /></Field>
                <Field label="To (inclusive)" htmlFor="to"><input id="to" type="date" className="in" value={to} max={today} onChange={(e) => setTo(e.target.value)} /></Field>
              </div>
              {windowDays > 0 && rule && (
                <div className="stack-xs">
                  <Meter value={windowDays} max={rule.max_window_days} tone={windowDays > rule.max_window_days ? 'bad' : undefined} />
                  <span className={`xs ${windowDays > rule.max_window_days ? 'bad-text' : 'muted'}`}>{windowDays} of {rule.max_window_days} days allowed for your kind of authority</span>
                </div>
              )}
            </div>
          </div>

          <div className="form-sec">
            <div className="intro"><h4><span className="n">3</span>Legal instrument</h4><p>Court order, tax notice or production order. Only its SHA-256 is published; the file never leaves this device. Send custodians a copy through your secure channel so they can match the hash when they review.</p></div>
            <div className="stack-s">
              <Field label="Document" htmlFor="doc">
                <input
                  id="doc"
                  type="file"
                  className="in"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    setDoc(f ? { name: f.name, size: f.size, hash: await sha256Hex(new Uint8Array(await f.arrayBuffer())) } : null);
                  }}
                />
              </Field>
              {doc && (
                <div className="hash row-s" style={{ flexWrap: 'nowrap' }}>
                  <Icon name="docCheck" size={15} color="var(--ok)" />
                  <span className="grow"><b style={{ fontFamily: 'var(--sans)', fontWeight: 500 }}>{doc.name}</b> · sha256 {short(doc.hash, 12, 8)}</span>
                </div>
              )}
              <Field label="Your reference" htmlFor="ref" help="Case or file number. Published.">
                <input id="ref" className="in" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={64} placeholder="e.g. HMRC/2026/00412" />
              </Field>
            </div>
          </div>

          <div className="form-sec">
            <div className="intro"><h4><span className="n">4</span>Holder notice</h4><p>The holder is told the moment you file, unless your rules allow a seal.</p></div>
            <div className="stack-s">
              <label className="choice">
                <input type="radio" name="seal" checked={!sealed} onChange={() => setSealed(false)} />
                <div className="stack-xs"><b>Notify the holder now</b><span className="small muted">The account is named on the public log and its holder is told by email.</span></div>
              </label>
              <label className="choice" style={!rule?.max_embargo_days ? { opacity: 0.6 } : undefined}>
                <input type="radio" name="seal" checked={sealed} disabled={!rule?.max_embargo_days} onChange={() => setSealed(true)} />
                <div className="stack-xs">
                  <b>Seal the account for a limited time</b>
                  <span className="small muted">{rule?.max_embargo_days ? `The filing is public at once, but the account is hidden and its holder not told until the seal ends (at most ${rule.max_embargo_days} days).` : 'Not allowed for your kind of authority in your country.'}</span>
                </div>
              </label>
              {sealed && (
                <Field label="Seal for (days)" htmlFor="embargo" error={!sealOk ? `Between 1 and ${rule?.max_embargo_days} days.` : undefined}>
                  <input id="embargo" type="number" className="in" style={{ maxWidth: 160 }} min={1} max={rule?.max_embargo_days || 3660} value={embargo} onChange={(e) => setEmbargo(Number(e.target.value))} />
                </Field>
              )}
            </div>
          </div>
        </div>

        <aside className="stack sticky">
          <section className="card">
            <div className="card-h"><div className="grow"><h3>Before you file</h3><p>The registry enforces every rule below on-chain.</p></div></div>
            <div className="card-b" style={{ paddingTop: 4, paddingBottom: 4 }}>
              <ul className="checklist">
                <Check ok={acc.requester?.status === 'active'} detail={acc.requester ? `${KIND_LABEL[acc.requester.kind]} · ${acc.requester.country}` : undefined}>Accredited authority</Check>
                <Check ok={Boolean(rule)} wait={rules.isLoading} detail={rule ? `Period up to ${rule.max_window_days} days · approval lasts ${rule.expiry_days} days` : 'No rules for your country yet: filings would be refused'}>Rules in force</Check>
                <Check ok={validSubject} wait={!subject}>Account address</Check>
                <Check ok={periodOk} wait={!from}>Period within the rules</Check>
                <Check ok={Boolean(doc)} wait={!doc}>Instrument hashed</Check>
                <Check ok={refOk} wait={!reference}>Reference</Check>
                {sealed && <Check ok={sealOk}>Sealing allowed</Check>}
              </ul>
            </div>
            <div className="card-f stack-s" style={{ color: 'var(--text-2)' }}>
              <span className="small row-s"><Icon name="fingerprint" size={15} color="var(--brand)" />You confirm twice with your passkey: once to derive this warrant’s private delivery key, once to sign the filing.</span>
              <button className="btn pri block" disabled={!ready || submit.busy}>
                {submit.busy ? <Spinner /> : <Icon name="scale" size={16} />} {submit.busy ? 'Filing on Stellar…' : 'File the warrant'}
              </button>
              {!ready && missing.length > 0 && (
                <span className="small bad-text">{missing[0]}{missing.length > 1 ? ` · ${missing.length - 1} more in the checklist` : ''}</span>
              )}
            </div>
          </section>
          {acc.requester && (
            <Note tone="mut" icon="globe" title="Jurisdiction">
              {acc.requester.name} may file against verified accounts in <Country code={acc.requester.country} /> only. The registry checks the account’s country on-chain.
            </Note>
          )}
          <ErrorNote error={submit.error} />
          {refused && <Note tone="bad" title="The registry refused this filing">{refused}. The refusal is on the public record.</Note>}
        </aside>
      </form>
    </div>
  );
}
