import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type AccessMember, giveAccess, needsRenewal, removeAccess, scopeLabel, setUpReceiving, useAccess } from '../../lib/access';
import { plural } from '../../lib/format';
import type { OrgContext } from '../../lib/useOrg';
import { Await, Btn, Checks, Dialog, ErrorNote, Flow, Note, Table, Tag, Term, toast, useAction } from '../../ui/kit';
import { ROLE, roleName } from './OrgPage';

const CAN_HOLD = ['owner', 'admin', 'officer'];

/**
 * Who can sign for the organization's account. The person who created it can
 * let other officers sign for the contracts the organization uses; they
 * cannot then add or remove anyone themselves.
 */
export function AccountAccess({ ctx }: { ctx: OrgContext }) {
  const qc = useQueryClient();
  const access = useAccess(ctx.org.id);
  const [target, setTarget] = useState<{ member: AccessMember; op: 'give' | 'remove' } | null>(null);
  const [steps, setSteps] = useState<string[]>([]);
  const account = ctx.account!;
  const business = access.data?.kind === 'business';
  const progress = (s: string) => setSteps((p) => [...p, s]);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['access', ctx.org.id] }), qc.invalidateQueries({ queryKey: ['me'] })]);
  // A passkey the account can check and, for a business, one set up to receive the balance.
  const eligible = (m: AccessMember) => m.passkeys.filter((p) => p.keyData && (!business || p.sealingKey));

  const act = useAction(async () => {
    const t = target!;
    setSteps([]);
    // Renewing keeps the passkey the access was given to.
    const passkey = eligible(t.member).find((p) => p.credentialId === t.member.access?.credentialId) ?? eligible(t.member)[0];
    if (t.op === 'give') await giveAccess(ctx.org.id, account, access.data!, t.member, passkey, progress);
    else await removeAccess(ctx.org.id, account, t.member, progress);
    await refresh();
    setTarget(null);
    toast(t.op === 'give' ? (t.member.access ? `${t.member.name}’s access is renewed` : `${t.member.name} can now sign`) : `${t.member.name} can no longer sign`);
  });
  // The person's first passkey: the one their own account was created with.
  const mine = ctx.me.passkeys[0];
  const setUp = useAction(async () => {
    await setUpReceiving(mine!.credential_id);
    await refresh();
    toast('Your passkey is set up');
  });
  const ask = (member: AccessMember, op: 'give' | 'remove') => { setSteps([]); act.setError(null); setTarget({ member, op }); };
  const close = () => setTarget(null);

  return (
    <>
      <p>A role says what someone may do. <Term k="signing">Signing access</Term> is what makes it work: it lets their own passkey act for {ctx.org.legal_name}. Only the person who created the account can give or remove it.</p>
      <Await q={access} what="Signing access could not be loaded" lines={5}>
        {(a) => {
          const iCreated = !account.rules && ctx.me.passkeys.some((p) => p.credential_id === account.credential_id);
          const me = a.members.find((m) => m.userId === ctx.me.user.id);
          const creator = a.members.find((m) => m.creator);
          const who = creator?.name ?? 'the person who created the account';
          const prompts = a.scope.length + (business ? 1 : 0);
          return (
            <>
              {me && !me.creator && !iCreated && (me.access ? <Note tone="ok" title="You can sign for this account">With your own passkey. Only {who} can change who has access.</Note>
                : !CAN_HOLD.includes(me.role) ? null
                  : business && !me.passkeys.some((p) => p.sealingKey) ? (
                    <>
                      <Note tone="warn" title="Set up your passkey to get access" action={<Btn sm kind="pri" icon="finger" busy={setUp.busy} disabled={!mine} onClick={() => setUp.run()}>Set up my passkey</Btn>}>The balance is private, so your passkey has to be ready to receive it. One confirmation, and nothing secret leaves your device. Then ask {who} to give you access.</Note>
                      <ErrorNote error={setUp.error} />
                    </>
                  ) : <Note tone="info" title="You don’t have signing access yet">Ask {who} to open this page and give it to you.</Note>)}
              <Table
                cols={['Person', 'Role', 'What the role allows', 'Can sign', 'Change']}
                rows={a.members.map((m) => {
                  const holds = CAN_HOLD.includes(m.role);
                  const ready = eligible(m).length > 0;
                  return {
                    key: m.userId,
                    cells: [
                      <><b>{m.name}</b>{m.userId === ctx.me.user.id && ' (you)'}</>, roleName(m.role), ROLE[m.role],
                      m.creator ? <><Tag tone="ok">Yes</Tag> Created the account</> : m.access ? (needsRenewal(a, m) ? <><Tag tone="warn">Yes</Tag> Not for bank transfers yet</> : <Tag tone="ok">Yes</Tag>) : !holds ? 'Members can’t sign' : <Tag tone="warn">{ready ? 'Not yet' : 'Passkey not set up'}</Tag>,
                      !iCreated || m.creator ? '' : m.access ? <div className="acts">{needsRenewal(a, m) && ready && <Btn sm kind="pri" onClick={() => ask(m, 'give')}>Renew</Btn>}<Btn sm onClick={() => ask(m, 'remove')}>Remove access</Btn></div>
                        : holds && (ready ? <Btn sm first="signing" onClick={() => ask(m, 'give')}>Give access</Btn> : `Ask ${m.name.split(/\s+/)[0]} to open this page and set up their passkey`),
                    ],
                  };
                })}
              />
              {target && (
                <Dialog
                  title={target.op === 'give' ? (target.member.access ? `Renew ${target.member.name}’s access?` : `Let ${target.member.name} sign?`) : `Remove signing access for ${target.member.name}?`} onClose={close} busy={act.busy}
                  footer={act.busy ? undefined : <><Btn onClick={close}>{target.op === 'give' ? 'Cancel' : 'Keep access'}</Btn><Btn kind={target.op === 'give' ? 'pri' : 'dng'} icon="finger" onClick={() => act.run()}>{act.error ? 'Try again' : target.op === 'give' ? (target.member.access ? 'Renew' : 'Give access') : 'Remove access'}</Btn></>}
                >
                  {act.busy || act.error != null ? <Flow steps={steps} error={act.error} /> : target.op === 'give' ? (
                    <>
                      <Checks items={[
                        ['ok', 'They use their own passkey', `It will work for: ${a.scope.map(scopeLabel).join(', ').toLowerCase()}.`],
                        business && ['warn', 'They will see the balance and every amount', 'Removing access later stops them from paying, not from reading.'],
                        ['ok', 'They cannot add or remove anyone', 'Only you can.'],
                      ]} />
                      <p className="fine">Your device asks for your passkey {plural(target.member.access ? a.scope.filter((c) => target.member.access!.rules[c] === undefined).length + (business ? 1 : 0) : prompts, 'time')}.</p>
                    </>
                  ) : (
                    <>
                      <p>They can no longer {business ? 'send, withdraw or run payroll' : 'act for the organization'}. This takes effect at once.</p>
                      {business && <Note tone="warn" title="They may still be able to read the balance">Someone who has had access to a business account keeps the ability to read its amounts. To stop that too, the business would need a new account.</Note>}
                    </>
                  )}
                </Dialog>
              )}
            </>
          );
        }}
      </Await>
    </>
  );
}
