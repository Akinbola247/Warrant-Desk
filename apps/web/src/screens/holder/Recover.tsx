import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { balanceFromEvents } from '../../lib/backend';
import { date, money } from '../../lib/format';
import { Icon, Note, Tag } from '../../ui/kit';
import { ChainPanel, ChainRow, PhoneShell } from '../../ui/shell';
import { NoHolder, useHolder } from './common';

const RPC_DAYS = 7;

export default function HolderRecover() {
  const { s, me } = useHolder();
  const [stage, setStage] = useState<0 | 1 | 2 | 3>(0);
  const [progress, setProgress] = useState(0);

  const events = me
    ? s.transfers.filter((t) => t.status === 'settled' && (t.from === me.id || t.to === me.id)).sort((a, b) => a.at.localeCompare(b.at))
    : [];
  const cutoff = new Date(Date.now() - RPC_DAYS * 86_400_000).toISOString();
  const recent = events.filter((e) => e.at >= cutoff);
  const rebuilt = me ? balanceFromEvents(events, me.id) : 0;
  const rpcOnly = me ? balanceFromEvents(recent, me.id) : 0;

  useEffect(() => {
    if (stage !== 2) return;
    if (progress >= events.length) {
      const t = setTimeout(() => setStage(3), 300);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setProgress((p) => p + 1), 90);
    return () => clearTimeout(t);
  }, [stage, progress, events.length]);

  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;

  return (
    <PhoneShell
      side={
        <>
          <ChainPanel title="Why an archive is needed">
            <ChainRow k="Stellar RPC keeps" v={`~${RPC_DAYS} days of events`} />
            <ChainRow k="Your account opened" v={date(me.createdAt)} />
            <ChainRow k="Events in RPC now" v={String(recent.length)} />
            <ChainRow k="Events in archive" v={String(events.length)} />
            <hr />
            <div className="row-k">
              A confidential balance is a chain of encrypted updates. Lose the old events and you can't prove your history. Harbor's archive keeps
              every confidential-USDC event; your phone checks each one against its Stellar transaction before using it.
            </div>
          </ChainPanel>
          <div className="card card-p stack-s small">
            <span className="lbl">Nothing secret is in the archive</span>
            <p className="muted">The archive holds the same ciphertexts that were on-chain. Only your passkey decrypts them, on your phone.</p>
          </div>
        </>
      }
    >
      <h2>Recover on a new phone</h2>
      <p className="muted small">
        Signed in as <strong>{me.name}</strong>. Your passkey synced to this phone; now rebuild your balance and history.
      </p>

      <ol className="timeline">
        <li>
          <span className={`dot ${stage >= 1 ? 'ok' : ''}`} />
          <div className="strong small">Sign in with your passkey</div>
          {stage === 0 && (
            <button className="btn pri sm" style={{ marginTop: 8 }} onClick={() => setStage(1)}>
              <Icon name="fingerprint" size={16} /> Use passkey
            </button>
          )}
        </li>
        <li>
          <span className={`dot ${stage >= 2 ? 'ok' : ''}`} />
          <div className="strong small">Fetch your events</div>
          <div className="xs muted">
            Stellar RPC: {recent.length} from the last {RPC_DAYS} days · archive: {events.length} since {date(me.createdAt)}
          </div>
          {stage === 1 && (
            <button className="btn pri sm" style={{ marginTop: 8 }} onClick={() => { setProgress(0); setStage(2); }}>
              <Icon name="archive" size={16} /> Fetch from RPC + archive
            </button>
          )}
        </li>
        <li>
          <span className={`dot ${stage >= 3 ? 'ok' : stage === 2 ? 'warn' : ''}`} />
          <div className="strong small">Decrypt on this phone and check</div>
          {stage === 2 && (
            <div className="xs muted">
              Checked {progress} of {events.length} events against their Stellar transactions…
            </div>
          )}
        </li>
      </ol>

      {stage === 3 && (
        <div className="stack">
          <div className="card card-p stack-s">
            <span className="lbl">Rebuilt balance</span>
            <div className="balance num">{money(rebuilt)}</div>
            <Tag tone={rebuilt === me.balance ? 'ok' : 'bad'} icon={rebuilt === me.balance ? 'check' : 'x'}>
              {rebuilt === me.balance ? 'Matches your on-chain balance' : 'Does not match'}
            </Tag>
          </div>
          <Note tone="warn" title={`With the RPC alone: ${money(rpcOnly)}`}>
            The last {RPC_DAYS} days hold only {recent.length} of your {events.length} events. Without the archive your history before{' '}
            {date(cutoff)} would be gone.
          </Note>
          <Link to="/holder" className="btn pri block">
            Done
          </Link>
        </div>
      )}
    </PhoneShell>
  );
}
