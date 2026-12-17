import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, chain } from '../../lib/client';
import { dateTime } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { useWorkspace } from '../../lib/workspace';
import { Btn, ErrorNote, Head, Loading, Note, TxLink, toast, useAction } from '../../ui/kit';

interface FaucetStatus {
  amount: string;
  state: 'ready' | 'cooling' | 'deploying';
  nextAt: string | null;
}

export default function Faucet() {
  const me = useMe().data!;
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [hash, setHash] = useState<string | null>(null);
  const account = me.accounts.find((a) => a.org_id === (ws.org?.id ?? null));
  const back = ws.org ? `/org/${ws.org.id}/wallet` : '/home';
  const label = ws.org ? 'Money' : 'Home';
  const status = useQuery({
    queryKey: ['faucet', account?.address],
    enabled: chain.network === 'testnet' && account?.status === 'deployed',
    queryFn: () => api<FaucetStatus>(`/accounts/${account!.address}/faucet`),
  });
  const claim = useAction(async () => {
    const result = await api<{ hash: string }>(`/accounts/${account!.address}/faucet`, {});
    setHash(result.hash);
    toast('10 test USDC sent');
    await qc.invalidateQueries({ queryKey: ['faucet', account!.address] });
  });
  const go = <Btn sm kind="pri" to={back}>{ws.org ? 'Go to Money' : 'Go to your money'}</Btn>;

  let body;
  if (chain.network !== 'testnet') body = <Note tone="info" title="Test USDC is not available on this network">Add real USDC from {label} instead.</Note>;
  else if (!account) body = <Note tone="info" title="There is no account to send it to yet" action={ws.org && <Btn sm to={`/org/${ws.org.id}`}>Open Organization</Btn>}>{ws.org ? 'An owner or admin creates the account first.' : 'Your account is still being prepared.'}</Note>;
  else if (account.status !== 'deployed' || status.data?.state === 'deploying') body = <Note tone="info" title="The account is still being created">Test USDC can be sent in about a minute.</Note>;
  else if (status.isPending) body = <Loading lines={3} />;
  else if (hash) body = <Note tone="ok" title="10 test USDC is on its way" action={go}>It arrives as public money. Show your balance and it moves in, which asks for your passkey. <TxLink tx={hash} /></Note>;
  else if (status.data?.state === 'cooling') body = <Note tone="ok" title="You’ve had today’s 10 test USDC" action={go}>{status.data.nextAt ? `More will be available on ${dateTime(status.data.nextAt)}.` : 'More will be available tomorrow.'}</Note>;
  else {
    body = (
      <>
        <ErrorNote error={status.error ?? claim.error} />
        <div className="acts"><Btn kind="pri" icon="plus" busy={claim.busy} onClick={() => claim.run()}>{claim.busy ? 'Sending…' : 'Get 10 test USDC'}</Btn></div>
        <p className="fine">{claim.busy ? 'Getting test USDC on Stellar and sending it to this account. The first time can take a minute.' : 'Once a day for each account. Turning on private payments includes the first 10.'}</p>
      </>
    );
  }
  return (
    <>
      <Head title="Get test USDC" sub="Something to send while you try Warrant Desk." back={[label, back]} />
      <Note title="This is play money">Test USDC has no value. It only works on the test network.</Note>
      {body}
    </>
  );
}
