import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type AccessMember, giveAccess, removeAccess, scopeLabel, setUpReceiving, useAccess } from '../../lib/access';
import type { OrgContext } from '../../lib/useOrg';
import { ago, dateTime } from '../../lib/format';
import { Avatar, Dialog, ErrorNote, Icon, Loading, Note, Spinner, Tag, useAction } from '../../ui/kit';

function Steps({ steps, done }: { steps: string[]; done: boolean }) {
  if (!steps.length) return null;
  return (
    <ul className="progress-list">
      {steps.map((s, i) => (
        <li key={i}>{i < steps.length - 1 || done ? <Icon name="checkCircle" size={15} color="var(--brand)" /> : <Spinner />} {s}</li>
      ))}
    </ul>
  );
}

const CAN_HOLD = ['owner', 'admin', 'officer'];

/**
 * Who can sign for the organization's account. The officer who created it
 * can let other officers sign for the contracts the organization uses; they
 * cannot then add or remove anyone themselves.
 */
export function AccountAccess({ ctx, say }: { ctx: OrgContext; say: (m: string) => void }) {
  const qc = useQueryClient();
  const access = useAccess(ctx.org.id);
  const [target, setTarget] = useState<{ member: AccessMember; op: 'give' | 'remove' } | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const account = ctx.account!;
  const progress = (s: string) => setSteps((p) => [...p, s]);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['access', ctx.org.id] }), qc.invalidateQueries({ queryKey: ['me'] })]);
  const needsSealing = access.data?.kind === 'business';
  // A passkey the account can check, and, for a business, one set up to receive the key.
  const eligible = (m: AccessMember) => m.passkeys.filter((p) => p.keyData && (!needsSealing || p.sealingKey));

  const act = useAction(async () => {
    const t = target!;
    setSteps([]);
    if (t.op === 'give') {
      await giveAccess(ctx.org.id, account, access.data!, t.member, eligible(t.member)[0], progress);
      say(`${t.member.name} can now sign for the account`);
    } else {
      await removeAccess(ctx.org.id, account, t.member, progress);
      say(`${t.member.name} can no longer sign for the account`);
    }
    await refresh();
    setTarget(null);
  });
  // The person's first passkey: the one their own account was created with.
  const mine = ctx.me.passkeys[0];
  const setUp = useAction(async () => {
    await setUpReceiving(mine!.credential_id);
    await refresh();
    say('Your passkey can now receive the account key');
  });

  if (access.isLoading) return <Loading />;
  if (access.error) return <ErrorNote error={access.error} />;
  const a = access.data!;
  const iAmCreator = !account.rules && ctx.me.passkeys.some((p) => p.credential_id === account.credential_id);
  const myRow = a.members.find((m) => m.userId === ctx.me.user.id);
  const creator = a.members.find((m) => m.creator);
  const scope = a.scope.map(scopeLabel).join(' and ').toLowerCase();

  return (
    <section className="card">
      <div className="card-h">
        <div className="grow">
          <h3>Who can sign for the account</h3>
          <p>
            {creator ? `${creator.name} created the account and controls it.` : 'The officer who created the account controls it.'} They can let other officers sign for
            {' '}{scope} with their own passkeys. Those officers cannot add or remove anyone.
          </p>
        </div>
      </div>

      {!iAmCreator && myRow && !myRow.creator && (
        <div className="card-b" style={{ paddingBottom: 0 }}>
          {myRow.access ? (
            <Note tone="ok" icon="checkCircle">You can sign for {scope} with your passkey. Only {creator?.name ?? 'the account’s creator'} can change who has access.</Note>
          ) : CAN_HOLD.includes(myRow.role) && needsSealing && !myRow.passkeys.some((p) => p.sealingKey) ? (
            <Note tone="info" icon="key" title="Set up your passkey to receive access">
              The account’s balance is encrypted. Set up your passkey so {creator?.name ?? 'its creator'} can share the account’s key with you. Your
              passkey confirms once; nothing secret leaves your device.
              <div style={{ marginTop: 10 }}>
                <button className="btn sm pri" onClick={() => setUp.run()} disabled={setUp.busy || !mine}>
                  {setUp.busy ? <Spinner /> : <Icon name="fingerprint" size={14} />}Set up my passkey
                </button>
              </div>
              <ErrorNote error={setUp.error} />
            </Note>
          ) : CAN_HOLD.includes(myRow.role) ? (
            <Note tone="mut" icon="clock">Ask {creator?.name ?? 'the account’s creator'} to give you access from this page.</Note>
          ) : null}
        </div>
      )}

      <div className="scroll-x">
        <table className="t">
          <thead><tr><th>Person</th><th>Access</th><th className="right">{iAmCreator ? 'Action' : ''}</th></tr></thead>
          <tbody>
            {a.members.map((m) => {
              const can = eligible(m);
              return (
                <tr key={m.userId}>
                  <th><span className="row-s" style={{ flexWrap: 'nowrap' }}><Avatar name={m.name} size="sm" /><span>{m.name}<span className="sub">{m.email} · {m.role}</span></span></span></th>
                  <td>
                    {m.creator ? (
                      <><Tag tone="ok" icon="shield">Controls the account</Tag><span className="sub">Created it with their passkey</span></>
                    ) : m.access ? (
                      <><Tag tone="info" icon="key">Can sign</Tag><span className="sub" title={dateTime(m.access.grantedAt)}>{Object.keys(m.access.rules).map(scopeLabel).join(' · ')} · since {ago(m.access.grantedAt)}</span></>
                    ) : !CAN_HOLD.includes(m.role) ? (
                      <span className="small muted">Members can view only</span>
                    ) : needsSealing && !m.passkeys.some((p) => p.sealingKey) ? (
                      <span className="small muted">No access · passkey not set up yet</span>
                    ) : (
                      <span className="small muted">No access</span>
                    )}
                  </td>
                  <td className="right">
                    {iAmCreator && !m.creator && (m.access ? (
                      <button className="btn sm dng" onClick={() => { setSteps([]); setTarget({ member: m, op: 'remove' }); }}>Remove</button>
                    ) : CAN_HOLD.includes(m.role) && (
                      <button className="btn sm sec" disabled={!can.length} title={can.length ? undefined : 'They need to set up their passkey first'} onClick={() => { setSteps([]); setTarget({ member: m, op: 'give' }); }}>
                        Give access
                      </button>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {target && (
        <Dialog
          title={target.op === 'give' ? `Let ${target.member.name} sign for the account` : `Remove ${target.member.name}’s access`}
          icon={target.op === 'give' ? 'key' : 'alert'}
          tone={target.op === 'give' ? 'brand' : 'bad'}
          onClose={() => !act.busy && setTarget(null)}
          footer={
            <>
              <button className="btn sec" onClick={() => setTarget(null)} disabled={act.busy}>Cancel</button>
              <button className={`btn ${target.op === 'give' ? 'pri' : 'dng'}`} onClick={() => act.run()} disabled={act.busy}>
                {act.busy && <Spinner />}{target.op === 'give' ? 'Give access' : 'Remove access'}
              </button>
            </>
          }
        >
          <div className="stack">
            {target.op === 'give' ? (
              <>
                <p>
                  {target.member.name} will be able to sign with their own passkey for {scope}. They will not be able to add or remove anyone, or
                  change the account.
                </p>
                {needsSealing && <p className="small muted">You also share the key to the account’s encrypted balance, sealed so only their passkey can open it.</p>}
                <Note tone="info" icon="fingerprint">
                  You confirm with your passkey {needsSealing ? 'once to unlock the account key, then ' : ''}once for each of: {a.scope.map(scopeLabel).join(', ')}.
                </Note>
              </>
            ) : (
              <>
                <p>Their passkey is removed from the account on-chain. From then on they cannot sign for it.</p>
                {needsSealing && (
                  <Note tone="warn" icon="alert">They keep the account key they were given, so they can still read the balance; they can no longer move it. To cut off reading too, the business would need a new account.</Note>
                )}
              </>
            )}
            <Steps steps={steps} done={!act.busy && !act.error} />
            <ErrorNote error={act.error} />
          </div>
        </Dialog>
      )}
    </section>
  );
}
