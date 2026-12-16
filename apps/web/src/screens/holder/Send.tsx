import { useState } from 'react';
import { Link } from 'react-router-dom';
import { accountOf, isDenied, send } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { money, short } from '../../lib/format';
import { IDS } from '../../lib/seed';
import type { Transfer } from '../../lib/types';
import { Avatar, ErrorNote, Field, Icon, Note, Tag, TxLink } from '../../ui/kit';
import { ChainPanel, ChainRow, PhoneShell } from '../../ui/shell';
import { cipher, LimitBar, NoHolder, ReviewBanner, useHolder } from './common';

export default function HolderSend() {
  const { s, me } = useHolder();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState<Transfer | null>(null);
  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;

  const recipient = accountOf(s, to.trim());
  const contacts = s.accounts.filter((a) => a.id !== me.id && a.review === 'approved').slice(0, 12);
  const amt = Number(amount);

  function submit() {
    setErr(null);
    try {
      setDone(send(me!.id, to.trim(), amt, memo.trim() || undefined));
    } catch (e) {
      setErr(e);
    }
  }

  const side = (
    <>
      <ChainPanel title="What this payment shows on Stellar">
        <ChainRow k="From" v={short(me.id, 4, 4)} />
        <ChainRow k="To" v={to.trim() ? short(to.trim(), 4, 4) : '—'} />
        <ChainRow k="Amount" v={amt > 0 ? cipher(me.id + to + amt, 10) + '…' : '—'} />
        <ChainRow k="Proof" v="valid · amount ≤ balance" />
        <hr />
        <div className="row-k">
          Addresses are public, amounts are not. The contract checks a proof that you have enough, plus the operator's allow list and deny list,
          before it moves anything.
        </div>
      </ChainPanel>
      <div className="card card-p stack-s small">
        <span className="lbl">Try a blocked payment</span>
        <p className="muted">Bluewater Trading is on the operator's deny list (sanctions match). The contract rejects any transfer to it.</p>
        <button className="btn sec sm" onClick={() => setTo(IDS.bluewater)}>
          Fill in GBLU…Q66N
        </button>
      </div>
    </>
  );

  if (done) {
    return (
      <PhoneShell side={side}>
        <div className="stack" style={{ paddingTop: 24 }}>
          <span className="role-icon">
            <Icon name="check" size={22} />
          </span>
          <h2>Sent {money(done.amount)}</h2>
          <p className="muted">
            To {accountOf(s, done.to)?.name} · settled on Stellar in about 5 seconds. Only you and {accountOf(s, done.to)?.name.split(' ')[0]} can see
            the amount.
          </p>
          <div className="small">
            Transaction <TxLink tx={done.tx} />
          </div>
          <button className="btn pri" onClick={() => { setDone(null); setAmount(''); setMemo(''); }}>
            Send another
          </button>
          <Link to="/holder" className="btn sec">
            Back to home
          </Link>
        </div>
      </PhoneShell>
    );
  }

  return (
    <PhoneShell side={side}>
      <h2>Send USDC</h2>
      <ReviewBanner me={me} />
      <Field label="To" htmlFor="to" help={recipient ? undefined : 'Paste a Stellar address or pick someone below.'}>
        <input id="to" className="in mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="G…" />
      </Field>
      {recipient && (
        <div className="row-s small">
          <Avatar name={recipient.name} tone={isDenied(s, recipient.id) ? 'red' : undefined} />
          <span className="strong">{recipient.name}</span>
          <span className="muted">{countryName(recipient.country)}</span>
          {isDenied(s, recipient.id) ? <Tag tone="bad">Deny list</Tag> : recipient.review === 'approved' ? <Tag tone="ok">Verified</Tag> : <Tag tone="warn">Not verified</Tag>}
        </div>
      )}
      {!to && (
        <div>
          <span className="lbl">Verified accounts</span>
          {contacts.map((c) => (
            <button
              key={c.id}
              type="button"
              className="list-item"
              style={{ width: '100%', background: 'none', border: 0, borderBottom: '1px solid var(--line-2)', cursor: 'pointer', textAlign: 'left' }}
              onClick={() => setTo(c.id)}
            >
              <span className="row-s">
                <Avatar name={c.name} />
                <span>
                  <span className="strong small">{c.name}</span>
                  <br />
                  <span className="xs muted">
                    {countryName(c.country)} · {short(c.id)}
                  </span>
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      <Field label="Amount (USDC)" htmlFor="amt" help={`Available: ${money(me.balance)}`}>
        <input id="amt" className="in num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0.00" />
      </Field>
      <Field label="Note (optional)" htmlFor="memo" help="Encrypted like the amount.">
        <input id="memo" className="in" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={60} />
      </Field>
      {me.review === 'approved' && <LimitBar s={s} me={me} />}
      <ErrorNote error={err} />
      <button type="button" className="btn pri block" disabled={!to.trim() || !(amt > 0) || me.review !== 'approved'} onClick={submit}>
        <Icon name="fingerprint" /> Confirm with passkey
      </button>
      <Note tone="mut">Fees are paid by Harbor. You don't need XLM.</Note>
    </PhoneShell>
  );
}
