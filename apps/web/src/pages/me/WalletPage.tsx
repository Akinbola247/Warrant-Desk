import { useMe } from '../../lib/queries';
import { Loading, PageHead } from '../../ui/kit';
import { WalletPanel } from '../../ui/WalletPanel';

export default function WalletPage() {
  const me = useMe().data!;
  const personal = me.accounts.find((a) => a.org_id === null);
  if (!personal) return <Loading what="Preparing your account" />;
  const canSign = me.passkeys.some((p) => p.credential_id === personal.credential_id);
  return (
    <div className="stack-l">
      <PageHead title="Wallet" sub="Confidential USDC: balances and amounts are encrypted on-chain. Only you can read them, and an authority only with an approved warrant." />
      <WalletPanel account={personal} verification={me.verification} canSign={canSign} verifyLink="/verify" />
    </div>
  );
}
