import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, chain } from '../../lib/client';
import { dateTime } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { useWorkspace } from '../../lib/workspace';
import { AccountLink, ErrorNote, Icon, Note, PageHead, Spinner, TxLink, useAction, useToast } from '../../ui/kit';

interface FaucetStatus {
  amount: string;
  state: 'ready' | 'cooling' | 'deploying';
  nextAt: string | null;
}

export default function Faucet() {
  const me = useMe().data!;
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [toast, say] = useToast();
  const [hash, setHash] = useState<string | null>(null);
  const account = ws.kind === 'personal' ? me.accounts.find((a) => a.org_id === null) : me.accounts.find((a) => a.org_id === ws.org.id);
  const walletTo = ws.kind === 'personal' ? '/home' : `/org/${ws.org.id}/wallet`;
  const settingsTo = ws.kind === 'personal' ? '/home' : `/org/${ws.org.id}`;
  const status = useQuery({
    queryKey: ['faucet', account?.address],
    enabled: chain.network === 'testnet' && account?.status === 'deployed',
    queryFn: () => api<FaucetStatus>(`/accounts/${account!.address}/faucet`),
  });
  const claim = useAction(async () => {
    const result = await api<{ hash: string }>(`/accounts/${account!.address}/faucet`, {});
    setHash(result.hash);
    await qc.invalidateQueries({ queryKey: ['faucet', account!.address] });
    say('10 USDC sent');
  });

  return (
    <div className="stack-l">
      {toast}
      <PageHead
        title="Get test USDC"
        sub="Test money so you can try a payment. It is not real. Each account can take 10 USDC once a day, then open Home and it moves into your confidential balance."
      />
      {chain.network !== 'testnet' ? (
        <Note tone="info">The faucet is not available on this network.</Note>
      ) : !account ? (
        <Note tone="info" title="This organization has no account yet">
          {ws.kind === 'personal' ? 'Your account is still being prepared.' : <>An owner or admin creates it from <Link to={settingsTo}>organization settings</Link>.</>}
        </Note>
      ) : account.status !== 'deployed' ? (
        <Note tone="info" icon="clock" title="Your account is still being created">The faucet can send to it once it is live on Stellar. This usually takes a few seconds.</Note>
      ) : (
        <section className="card">
          <div className="card-b stack" style={{ maxWidth: 640 }}>
            <div className="stack-s">
              <span className="lbl">To</span>
              <AccountLink id={account.address} />
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              The 10 USDC arrives as a public balance. Open the wallet and it moves into your confidential balance, which asks for your passkey.
            </p>
            {status.data?.state === 'cooling' && status.data.nextAt ? (
              <Note tone="ok" icon="check" title="Already sent today">You can request another 10 USDC after {dateTime(status.data.nextAt)}.</Note>
            ) : (
              <div className="row-s">
                <button className="btn pri" type="button" disabled={claim.busy || status.isLoading || status.data?.state === 'deploying'} onClick={() => claim.run()}>
                  {claim.busy ? <Spinner /> : <Icon name="download" size={15} />}
                  {claim.busy ? 'Sending test USDC…' : 'Send 10 USDC'}
                </button>
                <Link className="btn sec" to={walletTo}>{ws.kind === 'personal' ? 'Back to Home' : 'Open wallet'}</Link>
              </div>
            )}
            {claim.busy && <span className="small muted">Buying test USDC on Stellar and sending it to your account. This can take a minute the first time.</span>}
            {hash && <span className="small muted row-s">Sent in <TxLink tx={hash} /></span>}
            <ErrorNote error={status.error ?? claim.error} />
          </div>
        </section>
      )}
    </div>
  );
}
