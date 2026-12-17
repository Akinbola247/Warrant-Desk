import { ago, date } from '../../lib/format';
import { useMe } from '../../lib/queries';
import { Addr, Btn, CopyBtn, Empty, Head, Note, Row, Rows, Sec, Tag } from '../../ui/kit';
import { useSignOut } from '../../ui/shell';

export default function Security() {
  const me = useMe().data!;
  const leave = useSignOut();
  const single = me.passkeys.filter((p) => p.device_type !== 'multiDevice');
  return (
    <>
      <Head title="Passkeys" sub="What opens your account and signs your payments." />
      {single.length > 0 && (
        <Note tone="warn" title={single.length === me.passkeys.length ? 'Your passkey is on one device only' : 'One of your passkeys is on one device only'}>
          If you lose that device you cannot open the accounts it signs for, and Warrant Desk cannot recover them. Keep only what you can afford to lose here, or withdraw to another wallet.
        </Note>
      )}
      <Sec title={me.passkeys.length > 1 ? 'Your passkeys' : 'Your passkey'} sub="It stays on your device or in your password manager. We never have it.">
        {me.passkeys.length ? (
          <Rows>
            {me.passkeys.map((p) => {
              const synced = p.device_type === 'multiDevice';
              return (
                <Row key={p.credential_id} icon="finger" title={p.label ?? 'Passkey'} right={synced ? <Tag tone="ok">{p.backed_up ? 'Backed up' : 'Can be backed up'}</Tag> : <Tag tone="warn">One device</Tag>}>
                  {synced ? 'Works on every device signed in to the same phone or computer account. ' : 'Stored on one device only. '}Created {date(p.created_at)}{p.last_used_at && `, last used ${ago(p.last_used_at)}`}
                </Row>
              );
            })}
          </Rows>
        ) : <Empty icon="finger" title="No passkeys" />}
      </Sec>
      <Sec title="Accounts you can use">
        <Rows>
          {me.accounts.map((a) => {
            const org = me.organizations.find((o) => o.id === a.org_id);
            const mine = me.passkeys.some((p) => p.credential_id === a.credential_id);
            return (
              <Row key={a.address} icon={a.org_id ? 'org' : 'wallet'} title={a.org_id ? org?.legal_name ?? 'Organization' : 'Personal account'} right={<CopyBtn value={a.address}>Copy address</CopyBtn>}>
                <Addr id={a.address} />. {a.status !== 'deployed' ? 'Being created on Stellar' : a.org_id ? (mine ? 'Shared with people who have signing access' : 'You can look, but not sign') : 'Only you can use it'}
              </Row>
            );
          })}
        </Rows>
      </Sec>
      <div className="acts"><Btn icon="logout" onClick={() => leave('/signin')}>Sign out</Btn></div>
    </>
  );
}
