/** Developers: the apps this person builds on Warrant Desk, and a new one. */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { chain } from '../../lib/client';
import { type NewKey, ROLE_LABEL, devApi, useDevApps } from '../../lib/developers';
import { ago, plural } from '../../lib/format';
import { Await, Btn, Checks, Dialog, Empty, ErrorNote, Head, Note, Row, Rows, Sec, Tag, TextField, onSubmit, useAction } from '../../ui/kit';
import { KeyReveal, OriginsField, parseOrigins } from './parts';

export default function Apps() {
  const apps = useDevApps();
  const [making, setMaking] = useState(false);
  return (
    <>
      <Head
        title="Developers"
        sub="Add private USDC payments to your own product. Your users get passkey accounts; Warrant Desk pays the network fees and handles lawful access."
        actions={<><Btn icon="doc" href="/developers/docs" label="Documentation, opens in a new tab">Documentation</Btn><Btn kind="pri" icon="plus" onClick={() => setMaking(true)}>New app</Btn></>}
      />
      <Await q={apps} what="Your apps could not be loaded">
        {({ apps: list }) => (list.length ? (
          <Sec title="Your apps">
            <Rows>
              {list.map((a) => (
                <Row
                  key={a.id}
                  icon="code"
                  title={a.name}
                  to={`/developers/apps/${a.id}`}
                  right={a.status === 'active' ? <Tag>{ROLE_LABEL[a.role]}</Tag> : <Tag tone={a.status === 'suspended' ? 'bad' : 'mut'}>{a.status === 'suspended' ? 'Suspended' : 'Closed'}</Tag>}
                >
                  {plural(a.accounts, 'account')} · made {ago(a.created_at)}
                </Row>
              ))}
            </Rows>
          </Sec>
        ) : (
          <>
            <Empty icon="code" title="No apps yet" action={<Btn kind="pri" icon="plus" onClick={() => setMaking(true)}>Create your first app</Btn>}>
              An app gives your product its keys. Your web pages use the publishable key; your server uses the secret key.
            </Empty>
            <Sec title="How it works">
              <Checks items={[
                ['ok', 'Your users hold their own money', 'Each account is controlled by a passkey made on your site. Neither you nor Warrant Desk can move it.'],
                ['ok', 'Amounts are private', 'Payments between accounts are encrypted on Stellar. The proofs are not yet zero-knowledge. Moving money in and out is public, like any deposit.'],
                ['ok', 'Compliance is built in', 'Limits, the public deny list and warrants approved by two of three custodians apply to every account. Your product shows the notices.'],
                ['ok', 'No fees to set up', 'Warrant Desk pays the Stellar network fees for your users.'],
              ]} />
            </Sec>
          </>
        ))}
      </Await>
      {making && <NewApp onClose={() => setMaking(false)} />}
    </>
  );
}

function NewApp({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [origins, setOrigins] = useState('');
  const [tried, setTried] = useState(false);
  const [made, setMade] = useState<{ id: string; pk: NewKey; sk: NewKey } | null>(null);
  const parsed = parseOrigins(origins);
  const nameOk = name.trim().length >= 2;
  const make = useAction(async () => {
    const r = await devApi.create(name.trim(), parsed.list);
    await qc.invalidateQueries({ queryKey: ['dev-apps'] });
    const shown = (kind: NewKey['kind'], token: string): NewKey => ({ id: '', kind, token, hint: '', label: 'Default' });
    setMade({ id: r.app.id, pk: shown('publishable', r.publishableKey), sk: shown('secret', r.secretKey) });
  });
  const submit = onSubmit(() => {
    setTried(true);
    if (nameOk && !parsed.error) void make.run();
  });

  if (made) {
    return (
      <Dialog title="Your app is ready" onClose={() => nav(`/developers/apps/${made.id}`)} footer={<Btn kind="pri" onClick={() => nav(`/developers/apps/${made.id}`)}>I saved the secret key</Btn>}>
        <KeyReveal k={made.pk} />
        <KeyReveal k={made.sk} />
      </Dialog>
    );
  }
  return (
    <Dialog title="New app" sub="One app for each product. You can change all of this later." onClose={onClose} busy={make.busy}
      footer={<><Btn onClick={onClose} disabled={make.busy}>Cancel</Btn><Btn kind="pri" submit="new-app" busy={make.busy}>Create app</Btn></>}>
      <form id="new-app" onSubmit={submit}>
        <TextField label="Name" value={name} onChange={setName} max={80} autoFocus help="Your users see it when their device makes a passkey." error={tried && !nameOk ? 'Give the app a name of at least 2 characters.' : undefined} />
        <OriginsField value={origins} onChange={setOrigins} error={tried ? parsed.error : undefined} />
      </form>
      <ErrorNote error={make.error} />
      {chain.network === 'testnet' && <Note tone="info" title="Test mode">This service runs on the Stellar test network, so your keys are test keys and the USDC is test money.</Note>}
    </Dialog>
  );
}
