import { useMe } from '../../lib/queries';
import { ago, dateTime } from '../../lib/format';
import { Banner, Empty, Icon, PageHead, Tag } from '../../ui/kit';
import { AccountCard } from './Home';

export default function Security() {
  const me = useMe().data!;
  const deviceBound = me.passkeys.some((p) => p.device_type !== 'multiDevice');
  return (
    <div className="stack-l">
      <PageHead title="Passkeys and accounts" sub="Your passkey signs you in, controls your Stellar accounts, and derives the keys of your confidential balance on your device. There is no password to steal." />
      {deviceBound && (
        <Banner tone="warn" icon="alert" title="A device-bound passkey cannot be recovered">
          If you lose this device you lose control of the accounts it signs for. Prefer a passkey synced by your platform (iCloud Keychain, Google Password Manager, 1Password) or keep a second security key.
        </Banner>
      )}
      <section className="card">
        <div className="card-h"><div className="grow"><h3>Passkeys</h3><p>Held by your device or password manager. Warrant Desk only stores the public key.</p></div></div>
        {!me.passkeys.length ? <Empty icon="key" title="No passkeys" /> : (
          <div className="rows">
            {me.passkeys.map((p) => (
              <div key={p.credential_id} className="r">
                <span className="ic-tile brand"><Icon name="fingerprint" size={18} /></span>
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="t1">{p.label ?? 'Passkey'}</span>
                  <span className="t2">Created {dateTime(p.created_at)} · {p.last_used_at ? `last used ${ago(p.last_used_at)}` : 'never used'} · <span className="mono">{p.credential_id.slice(0, 10)}…</span></span>
                </span>
                {p.device_type === 'multiDevice' ? <Tag tone="ok" icon="refresh">Synced{p.backed_up ? ' · backed up' : ''}</Tag> : <Tag tone="warn" icon="alert">This device only</Tag>}
              </div>
            ))}
          </div>
        )}
      </section>
      <div className="section-h"><div><h3>Accounts</h3><p className="small muted">Smart accounts on Stellar, each controlled by one passkey.</p></div></div>
      <div className="grid2">
        {me.accounts.map((a) => (
          <AccountCard key={a.address} a={a} title={a.org_id ? me.organizations.find((o) => o.id === a.org_id)?.legal_name ?? 'Organization' : 'Personal account'} />
        ))}
      </div>
    </div>
  );
}
