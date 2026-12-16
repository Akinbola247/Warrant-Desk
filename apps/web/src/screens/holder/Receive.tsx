import { Copy, Icon, Note, PseudoQr } from '../../ui/kit';
import { ChainPanel, ChainRow, PhoneShell } from '../../ui/shell';
import { NoHolder, ReviewBanner, useHolder } from './common';
import { short } from '../../lib/format';

export default function HolderReceive() {
  const { me } = useHolder();
  if (!me) return <PhoneShell>{<NoHolder />}</PhoneShell>;
  return (
    <PhoneShell
      side={
        <>
          <ChainPanel title="What a payer sees">
            <ChainRow k="Your address" v={short(me.id, 6, 6)} />
            <ChainRow k="Your balance" v="encrypted" />
            <ChainRow k="Your name" v="not on-chain" />
            <hr />
            <div className="row-k">Sharing your address lets people pay you. It doesn't reveal your balance or your other payments.</div>
          </ChainPanel>
          <div className="card card-p stack-s small">
            <span className="lbl">Getting dollars in and out</span>
            <p className="muted">
              Payers can send confidential USDC directly. To add money from a bank or mobile money, use a local on-ramp (a Stellar anchor) and
              wrap it. To cash out, unwrap and use a local anchor. Wraps and cash-outs show their amount on-chain; payments in between don't.
            </p>
          </div>
        </>
      }
    >
      <h2>Receive USDC</h2>
      <ReviewBanner me={me} />
      <div className="card card-p stack" style={{ alignItems: 'center', textAlign: 'center' }}>
        <PseudoQr value={me.id} />
        <span className="mono break small">{me.id}</span>
        <div className="row">
          <Copy value={me.id} label="Copy address" />
        </div>
      </div>
      <Note tone="info" icon="info">
        Only verified accounts can pay you. If someone on the deny list tries, the payment fails on-chain and you never receive it.
      </Note>
      <div className="row-s xs muted">
        <Icon name="lock" size={13} /> Demo QR · not scannable
      </div>
    </PhoneShell>
  );
}
