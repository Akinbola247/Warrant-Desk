import { useState } from 'react';
import { Link } from 'react-router-dom';
import { accessFeed, isTransfer, nameOf, profileFor, transfersOf } from '../../lib/backend';
import { countryName } from '../../lib/countries';
import { date, money, short } from '../../lib/format';
import { Avatar, Icon, Tag } from '../../ui/kit';
import { ChainPanel, ChainRow, PhoneShell } from '../../ui/shell';
import { cipher, LimitBar, NoHolder, ReviewBanner, useHolder } from './common';

export default function HolderHome() {
  const { s, me } = useHolder();
  const [hide, setHide] = useState(false);
  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;
  const txs = transfersOf(s, me.id).slice(0, 8);
  const feed = accessFeed(s, me.id);
  const lastLook = feed.find((e) => e.kind === 'disclosure' || e.kind === 'warrant_filed');
  const p = profileFor(s, me.country);

  return (
    <PhoneShell
      side={
        <>
          <ChainPanel>
            <ChainRow k="Account" v={short(me.id, 6, 6)} />
            <ChainRow k="Balance" v={cipher(me.id + me.balance, 12) + '…'} />
            <ChainRow k="Readable by" v="you · auditor key (2 of 3)" />
            <hr />
            <div className="row-k">
              Your balance is stored as a ciphertext. Only your passkey can open it. The auditor key that could also open it is split between 3
              custodians; no one holds it whole.
            </div>
          </ChainPanel>
          <div className="card card-p stack-s small">
            <span className="lbl">Your rules</span>
            <div>
              Resident in <strong>{countryName(me.country)}</strong> · {p.name}
            </div>
            <div className="muted">
              Only {countryName(me.country)}'s accredited authorities can ask about you. Tax: at most {p.rules.tax.maxWindowDays} days per warrant,
              never secret. Regulators: at most {p.rules.regulator.maxWindowDays} days, may delay your notice up to {p.rules.regulator.maxEmbargoDays}{' '}
              days.
            </div>
          </div>
        </>
      }
    >
      <div className="between">
        <div className="row-s">
          <Avatar name={me.name} />
          <div>
            <div className="strong">{me.name}</div>
            <div className="xs muted">{countryName(me.country)}</div>
          </div>
        </div>
        {me.review === 'approved' ? <Tag tone="ok" icon="check">Verified</Tag> : <Tag tone="warn">In review</Tag>}
      </div>

      <ReviewBanner me={me} />

      <div className="card card-p stack-s">
        <div className="between">
          <span className="lbl">Confidential USDC</span>
          <button className="copy" onClick={() => setHide(!hide)} aria-pressed={hide}>
            {hide ? 'Show' : 'Hide'}
          </button>
        </div>
        <div className="balance num">{hide ? '••••••' : money(me.balance)}</div>
        <div className="row-s xs muted">
          <Icon name="lock" size={13} /> Only you can see this number
        </div>
      </div>

      <div className="grid2" style={{ gap: 8 }}>
        <Link to="/holder/send" className={`btn pri ${me.review !== 'approved' ? 'disabled' : ''}`} aria-disabled={me.review !== 'approved'}>
          <Icon name="send" /> Send
        </Link>
        <Link to="/holder/receive" className="btn sec">
          <Icon name="receive" /> Receive
        </Link>
      </div>

      {me.review === 'approved' && <LimitBar s={s} me={me} />}

      {lastLook && (
        <Link to="/holder/access" className="note warn small" style={{ textDecoration: 'none' }}>
          <Icon name="eye" />
          <span>
            <strong>{lastLook.title}</strong> · {date(lastLook.at)}. See who looked and what they got.
          </span>
        </Link>
      )}

      <div>
        <div className="between">
          <h3>Activity</h3>
          <Link to="/holder/statements" className="small">
            Statements
          </Link>
        </div>
        {txs.length === 0 && <p className="muted small" style={{ padding: '12px 0' }}>No payments yet. Share your address from Receive.</p>}
        {txs.map((t) => {
          const out = t.from === me.id && t.to !== me.id;
          const other = out ? t.to : t.from;
          const label =
            t.kind === 'wrap' ? 'Deposit' : t.kind === 'unwrap' ? 'Cash-out' : nameOf(s, other);
          const sign = t.kind === 'unwrap' || out ? '−' : '+';
          return (
            <div key={t.id} className="list-item">
              <div className="row-s" style={{ minWidth: 0 }}>
                <Avatar name={label} tone={t.status === 'failed' ? 'red' : isTransfer(t) ? undefined : 'gray'} />
                <div style={{ minWidth: 0 }}>
                  <div className="strong small">{label}</div>
                  <div className="xs muted">
                    {t.memo ?? ''} · {date(t.at)}
                  </div>
                </div>
              </div>
              <div className="right">
                {t.status === 'failed' ? (
                  <Tag tone="bad">Failed</Tag>
                ) : (
                  <span className="num strong small" style={{ color: sign === '+' ? 'var(--teal-d)' : undefined }}>
                    {sign}
                    {money(t.amount)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </PhoneShell>
  );
}
