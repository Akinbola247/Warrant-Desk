import { Link } from 'react-router-dom';
import { useOrg } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { Banner, Empty, ErrorNote, Loading, PageHead } from '../../ui/kit';
import { WalletPanel } from '../../ui/WalletPanel';

export default function OrgWallet() {
  const ctx = useOrgContext();
  const detail = useOrg(ctx?.org.id ?? '');
  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (detail.isLoading) return <Loading />;
  if (detail.error) return <ErrorNote error={detail.error} />;
  return (
    <div className="stack-l">
      <PageHead title="Wallet" sub={<>{ctx.org.legal_name}’s confidential USDC. Payments are signed with the passkey of an officer who has access to the account.</>} />
      {!ctx.account ? (
        <Banner tone="brand" icon="wallet" title="The organization has no account yet" action={<Link className="btn sm pri" to={`/org/${ctx.org.id}`}>Create it</Link>}>An owner or admin creates it from the organization settings.</Banner>
      ) : (
        <WalletPanel account={ctx.account} verification={detail.data!.verification} canSign={ctx.canSign} verifyLink={`/org/${ctx.org.id}`} />
      )}
    </div>
  );
}
