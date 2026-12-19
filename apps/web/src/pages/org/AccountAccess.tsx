import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  type Access, type AccessMember, type Outcome, changesNeedApproval, giveAccess, giveTeamAccess, isOlderAccess, needsRenewal, removeAccess, removeTeamAccess, scopeLabel, setThreshold,
  setUpReceiving, twoPeopleBlocker, useAccess,
} from '../../lib/access';
import { plural } from '../../lib/format';
import { type LedgerClock, dateOfLedger, endOfDayLedger, useLedgerClock } from '../../lib/ledgers';
import type { OrgContext } from '../../lib/useOrg';
import { Await, Btn, Checks, Dialog, ErrorNote, Flow, Note, Options, Sec, Table, Tag, Term, TextField, toast, useAction } from '../../ui/kit';
import { Requests } from '../../ui/requests';
import { ROLE, roleName } from './OrgPage';

const CAN_HOLD = ['owner', 'admin', 'officer'];
const NO_END = 0xffffffff;
const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** When a team member's access ends, in words; null for no end. */
function endWords(clock: LedgerClock | undefined, validUntil: number | null) {
  if (validUntil === null || validUntil === NO_END) return null;
  if (!clock) return { ended: false, day: '', text: 'Ends on a set date' };
  const ended = validUntil < clock.sequence;
  const day = dayFmt.format(dateOfLedger(clock, validUntil));
  return { ended, day, text: `${ended ? 'Ended' : 'Until'} ${day}` };
}

type Target = { member: AccessMember; op: 'give' | 'remove' };

/**
 * Who can sign for the organization's account. The person who created it adds
 * other officers to the account's team, each signing with their own account,
 * for a set time if they like; they cannot then add or remove anyone themselves.
 */
export function AccountAccess({ ctx }: { ctx: OrgContext }) {
  const qc = useQueryClient();
  const access = useAccess(ctx.org.id);
  const clock = useLedgerClock().data;
  const [target, setTarget] = useState<Target | null>(null);
  const [ends, setEnds] = useState<'never' | 'date'>('never');
  const [day, setDay] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const account = ctx.account!;
  const business = access.data?.kind === 'business';
  const progress = (s: string) => setSteps((p) => [...p, s]);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['access', ctx.org.id] }), qc.invalidateQueries({ queryKey: ['me'] })]);
  const onTeam = (a: Access, m: AccessMember) => a.teams && (!m.access || !isOlderAccess(m));
  /** The passkey that opens their own account: on a team, it signs and, for a business, receives the balance. */
  const teamPasskey = (m: AccessMember) => m.passkeys.find((p) => p.credentialId === m.personal?.credentialId);
  // Access given the earlier way: a passkey the account can check and, for a business, one set up to receive the balance.
  const eligible = (m: AccessMember) => m.passkeys.filter((p) => p.keyData && (!business || p.sealingKey));
  const ready = (a: Access, m: AccessMember) =>
    onTeam(a, m) ? Boolean(m.personal && teamPasskey(m)?.keyData && (!business || teamPasskey(m)?.sealingKey)) : eligible(m).length > 0;
  const tomorrow = isoDay(new Date(Date.now() + 86_400_000));
  const ledger = clock?.sequence ?? 0;
  const [thresholdSteps, setThresholdSteps] = useState<string[]>([]);
  const threshold = useAction(async (people: number) => {
    setThresholdSteps([]);
    const out = await setThreshold(account, access.data!, people, (s) => setThresholdSteps((p) => [...p, s]), ledger);
    await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['approvals'] })]);
    toast(out === 'asked' ? 'Sent for approval. It changes once another officer approves it.' : people > 1 ? 'Payments now need two people' : 'One person can pay alone again');
  });
  const until = ends === 'date' && day && clock ? endOfDayLedger(clock, day) : null;

  const act = useAction(async () => {
    const t = target!;
    const a = access.data!;
    setSteps([]);
    let outcome: Outcome = 'done';
    if (t.op === 'give') {
      if (onTeam(a, t.member)) {
        if (ends === 'date' && !until) throw new Error('Choose the last day of their access.');
        outcome = await giveTeamAccess(ctx.org.id, account, a, t.member, until, progress, ledger);
      } else {
        // Renewing access given the earlier way keeps the passkey it was given to.
        const passkey = eligible(t.member).find((p) => p.credentialId === t.member.access?.credentialId) ?? eligible(t.member)[0];
        await giveAccess(ctx.org.id, account, a, t.member, passkey, progress);
      }
    } else if (t.member.access?.member) {
      outcome = await removeTeamAccess(ctx.org.id, account, a, t.member, progress, ledger);
    } else {
      await removeAccess(ctx.org.id, account, t.member, progress);
    }
    await refresh();
    setTarget(null);
    if (outcome === 'asked') {
      await qc.invalidateQueries({ queryKey: ['approvals'] });
      toast('Sent for approval. It is made once another officer approves it.');
      return;
    }
    toast(t.op === 'remove' ? `${t.member.name} can no longer sign` : t.member.access ? `${t.member.name}’s access is updated` : `${t.member.name} can now sign`);
  });
  // The passkey that opens the person's own account.
  const mine = ctx.me.accounts.find((x) => !x.org_id)?.credential_id ?? ctx.me.passkeys[0]?.credential_id;
  const setUp = useAction(async () => {
    await setUpReceiving(mine!);
    await refresh();
    toast('Your passkey is set up');
  });
  const ask = (member: AccessMember, op: 'give' | 'remove') => {
    setSteps([]);
    act.setError(null);
    const v = member.access?.validUntil ?? null;
    setEnds(v === null ? 'never' : 'date');
    setDay(v !== null && clock ? isoDay(dateOfLedger(clock, v)) : '');
    setTarget({ member, op });
  };
  const close = () => setTarget(null);

  /** How many times the creator's passkey is asked, for a dialog about `m`. */
  const prompts = (a: Access, m: AccessMember) => {
    if (!onTeam(a, m)) return (m.access ? a.scope.filter((c) => m.access!.rules[c] === undefined).length : a.scope.length) + (business ? 1 : 0);
    const was = m.access?.validUntil ?? null;
    const changesEnd = !m.access ? until !== null : until !== was;
    return (business ? 1 : 0) + (a.team ? 0 : 1) + (changesEnd ? 1 : 0) + (m.access ? 0 : 1)
      + a.memberScope.filter((c) => !m.access || m.access.rules[c] === undefined || changesEnd).length;
  };

  return (
    <>
      <p>A role says what someone may do. <Term k="signing">Signing access</Term> is what makes it work: it lets them act for {ctx.org.legal_name} with their own passkey. Only the person who created the account can give or remove it.</p>
      <Await q={access} what="Signing access could not be loaded" lines={5}>
        {(a) => {
          const iCreated = !account.rules && !account.member && ctx.me.passkeys.some((p) => p.credential_id === account.credential_id);
          const me = a.members.find((m) => m.userId === ctx.me.user.id);
          const creator = a.members.find((m) => m.creator);
          const who = creator?.name ?? 'the person who created the account';
          const myEnd = me?.access?.member ? endWords(clock, me.access.validUntil) : null;
          const needsSetUp = business && me && !(a.teams ? me.passkeys.some((p) => p.credentialId === mine && p.sealingKey) : me.passkeys.some((p) => p.sealingKey));
          return (
            <>
              {me && !me.creator && !iCreated && (me.access ? (
                myEnd?.ended
                  ? <Note tone="warn" title="Your access has ended">It ended on {myEnd.day}. Ask {who} to renew it.</Note>
                  : <Note tone="ok" title="You can sign for this account">With your own passkey{myEnd ? `, ${myEnd.text.toLowerCase()}` : ''}. Only {who} can change who has access.</Note>
              ) : !CAN_HOLD.includes(me.role) ? null
                : needsSetUp ? (
                  <>
                    <Note tone="warn" title="Set up your passkey to get access" action={<Btn sm kind="pri" icon="finger" busy={setUp.busy} disabled={!mine} onClick={() => setUp.run()}>Set up my passkey</Btn>}>The balance is private, so your passkey has to be ready to receive it. One confirmation, and nothing secret leaves your device. Then ask {who} to give you access.</Note>
                    <ErrorNote error={setUp.error} />
                  </>
                ) : <Note tone="info" title="You don’t have signing access yet">Ask {who} to open this page and give it to you.</Note>)}
              <Table
                cols={['Person', 'Role', 'What the role allows', 'Can sign', 'Change']}
                rows={a.members.map((m) => {
                  const holds = CAN_HOLD.includes(m.role);
                  const end = m.access?.member ? endWords(clock, m.access.validUntil) : null;
                  const older = isOlderAccess(m);
                  return {
                    key: m.userId,
                    cells: [
                      <><b>{m.name}</b>{m.userId === ctx.me.user.id && ' (you)'}</>, roleName(m.role), ROLE[m.role],
                      m.creator ? <><Tag tone="ok">Yes</Tag> Created the account</>
                        : m.access ? (end?.ended ? <><Tag tone="bad">No</Tag> {end.text}</>
                          : needsRenewal(a, m) ? <><Tag tone="warn">Yes</Tag> Not for bank transfers yet</>
                            : <><Tag tone="ok">Yes</Tag>{end && ` ${end.text}`}</>)
                          : !holds ? 'Members can’t sign'
                            : <Tag tone="warn">{ready(a, m) ? 'Not yet' : 'Passkey not set up'}</Tag>,
                      !iCreated || m.creator ? '' : m.access ? (
                        <div className="acts">
                          {older ? needsRenewal(a, m) && ready(a, m) && <Btn sm kind="pri" onClick={() => ask(m, 'give')}>Renew</Btn>
                            : <Btn sm kind={end?.ended || needsRenewal(a, m) ? 'pri' : undefined} onClick={() => ask(m, 'give')}>{end?.ended ? 'Renew' : 'Change end date'}</Btn>}
                          <Btn sm onClick={() => ask(m, 'remove')}>Remove access</Btn>
                        </div>
                      ) : holds && (ready(a, m) ? <Btn sm first="signing" onClick={() => ask(m, 'give')}>Give access</Btn>
                        : `Ask ${m.name.split(/\s+/)[0]} to ${m.personal ? 'open this page and set up their passkey' : 'sign in once, so their own account is created'}`),
                    ],
                  };
                })}
              />
              {a.teams && business && a.team && (() => {
                const two = a.team.threshold > 1;
                const blocker = two ? null : twoPeopleBlocker(a, ledger);
                return (
                  <Sec title="Approvals for payments" sub={two ? 'Each payment needs two people: one asks, another approves with their own passkey.' : 'Anyone with signing access can pay alone.'}>
                    {two ? (
                      <Checks items={[
                        ['ok', 'Payments, payroll and bank withdrawals wait for a second person', 'Whoever asks signs first; the payment is sent the moment someone else approves it. Moving money in, and between this account’s own balances, needs one person.'],
                        ['ok', 'Changes to who has access need two people too', `${a.members.find((m) => m.creator)?.name ?? 'The person who created the account'} asks, and another officer approves.`],
                        ['warn', 'A request waits up to about a week', 'After that it expires and has to be asked again. While a payment waits, other payments from the account wait too.'],
                      ]} />
                    ) : (
                      <p>With two people, nobody can pay from {ctx.org.legal_name} alone, including you. Each officer approves with their own passkey, and approvers see the recipient and amount before they sign.</p>
                    )}
                    {iCreated && (
                      <>
                        {blocker && <p className="fine">{blocker}</p>}
                        {(threshold.busy || threshold.error != null) && <Flow steps={thresholdSteps} error={threshold.error} />}
                        <div className="acts">
                          {two ? <Btn icon="finger" busy={threshold.busy} onClick={() => threshold.run(1)}>Let one person pay alone</Btn>
                            : <Btn kind="pri" icon="finger" busy={threshold.busy} disabled={Boolean(blocker)} onClick={() => threshold.run(2)}>Require two people</Btn>}
                        </div>
                        {two && <p className="fine">Going back to one person also needs another officer’s approval.</p>}
                      </>
                    )}
                  </Sec>
                );
              })()}
              {a.teams && a.team && <Requests orgId={ctx.org.id} account={account} kinds={['team']} canSign={ctx.canSign} />}
              {target && (() => {
                const m = target.member;
                const team = onTeam(a, m);
                const change = Boolean(m.access);
                const title = target.op === 'remove' ? `Remove signing access for ${m.name}?`
                  : !change ? `Let ${m.name} sign?` : team ? `Change when ${m.name}’s access ends?` : `Renew ${m.name}’s access?`;
                const blocked = target.op === 'give' && team && ends === 'date' && (!day || !clock);
                return (
                  <Dialog
                    title={title} onClose={close} busy={act.busy}
                    footer={act.busy ? undefined : (
                      <>
                        <Btn onClick={close}>{target.op === 'give' ? 'Cancel' : 'Keep access'}</Btn>
                        <Btn kind={target.op === 'give' ? 'pri' : 'dng'} icon="finger" disabled={blocked} onClick={() => act.run()}>
                          {act.error ? 'Try again' : target.op === 'remove' ? 'Remove access' : !change ? 'Give access' : team ? 'Save' : 'Renew'}
                        </Btn>
                      </>
                    )}
                  >
                    {act.busy || act.error != null ? <Flow steps={steps} error={act.error} /> : target.op === 'give' ? (
                      <>
                        {team && (
                          <>
                            <Options label="How long" value={ends} onChange={setEnds} options={[
                              ['never', 'Until you remove it'],
                              ['date', 'Until a date', 'For a contractor, a stand-in or a fixed term'],
                            ]} />
                            {ends === 'date' && (
                              <TextField label="Last day of access" type="date" value={day} min={tomorrow} onChange={setDay}
                                help="It stops at the end of that day. The network keeps time in ledgers, so this is right to within a few minutes." />
                            )}
                          </>
                        )}
                        {!change && (
                          <Checks items={[
                            team
                              ? ['ok', 'They sign with their own account', `With the passkey that opens it. It works for: ${a.scope.map(scopeLabel).join(', ').toLowerCase()}.`]
                              : ['ok', 'They use their own passkey', `It will work for: ${a.scope.map(scopeLabel).join(', ').toLowerCase()}.`],
                            business && ['warn', 'They will see the balance and every amount', 'Removing access later stops them from paying, not from reading.'],
                            ['ok', 'They cannot add or remove anyone', 'Only you can.'],
                          ]} />
                        )}
                        <p className="fine">Your device asks for your passkey {plural(prompts(a, m), 'time')}.</p>
                        {team && changesNeedApproval(a, ledger) && <Note tone="info" title="This waits for another officer">Changes to who has access need two people. Once you confirm, another officer approves it on this page.</Note>}
                      </>
                    ) : (
                      <>
                        <p>They can no longer {business ? 'send, withdraw or run payroll' : 'act for the organization'}. {team && changesNeedApproval(a, ledger) ? 'This takes effect once another officer approves it.' : 'This takes effect at once.'}</p>
                        {business && <Note tone="warn" title="They may still be able to read the balance">Someone who has had access to a business account keeps the ability to read its amounts. To stop that too, the business would need a new account.</Note>}
                      </>
                    )}
                  </Dialog>
                );
              })()}
            </>
          );
        }}
      </Await>
    </>
  );
}
