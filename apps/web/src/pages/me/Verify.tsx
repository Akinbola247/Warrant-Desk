import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { useMe } from '../../lib/queries';
import { Banner, Icon, Note, PageHead, VSteps } from '../../ui/kit';
import { LegalNameEditor, SelfStart, VerificationSummary, VerificationTag, useSelfReturn } from '../../ui/verify';

export default function Verify() {
  const me = useMe().data!;
  const qc = useQueryClient();
  const v = me.verification;
  const verified = v.status === 'approved';
  const [params] = useSearchParams();
  const result = params.get('result');
  const checking = useSelfReturn(result, v);
  const personal = me.accounts.find((a) => a.org_id === null);
  const approved = v.status === 'approved';
  const recorded = Boolean(v.onchain_tx);
  const started = v.status !== 'not_started';
  const stop = v.status === 'rejected';

  return (
    <div className="stack-l">
      <PageHead
        title="Identity verification"
        meta={<VerificationTag v={v} />}
        sub="Until you verify, you can add and withdraw 500 USDC each way a month. Self raises that limit: your phone reads the chip in your passport or ID card and proves the checks in zero knowledge. Only the result is recorded on-chain."
      />
      {checking && <Banner tone="info" icon="hourglass" title="Self is confirming your result">This usually takes a few seconds. This page updates on its own.</Banner>}
      {!checking && result === 'failed' && !approved && !v.reason && <Banner tone="warn" icon="alert" title="The verification was not completed">You can try again whenever you are ready.</Banner>}
      {v.status === 'on_hold' && <Banner tone="warn" icon="clock" title="On hold">The operator is looking at your verification and will contact you by email.</Banner>}

      <div className="split">
        <section className="card">
          <div className="card-h"><div className="grow"><h3>{approved ? 'You are verified' : 'Verify with Self'}</h3><p>{approved ? 'Nothing more to do.' : 'About two minutes, with your phone and your passport or ID card.'}</p></div></div>
          <div className="card-b stack">
            <div className="stack-s">
              <span className="lbl">Legal name</span>
              <LegalNameEditor
                id="personal-name"
                value={me.user.name}
                canEdit
                locked={verified}
                help={verified ? 'Your identity is verified, so this name can no longer be changed.' : 'You can change this until your identity is verified.'}
                onSave={async (name) => {
                  await api('/me/name', { name }, 'PUT');
                  await qc.invalidateQueries({ queryKey: ['me'] });
                }}
              />
            </div>
            <VSteps
              steps={[
                { title: 'Install Self and add your document', state: started || approved ? 'done' : 'now', body: 'Get the Self app (iOS or Android) and hold your passport or biometric ID card to your phone so it can read the chip.' },
                { title: 'Prove the checks', state: stop ? 'stop' : approved || v.status === 'pending' ? 'done' : started ? 'now' : 'todo', body: 'Approve the request in Self. It proves you are 18 or over and not on a sanctions list, and shares only the country that issued your document.' },
                { title: 'Recorded on your account', state: recorded ? 'done' : approved || v.status === 'pending' ? 'now' : 'todo', body: personal?.status !== 'deployed' ? 'Your account is still being created; the result is recorded as soon as it is live.' : 'The compliance service writes the result to the policy contract.' },
              ]}
            />
            {v.status === 'pending' && !checking && <Note tone="info" icon="clock">Self accepted your proof and it is being confirmed.</Note>}
            {!checking && <SelfStart v={v} />}
            {v.status !== 'not_started' && <VerificationSummary v={v} />}
          </div>
        </section>

        <aside className="stack">
          <section className="card card-p stack-s">
            <span className="ic-tile brand"><Icon name="eye" size={18} /></span>
            <h3>What Warrant Desk sees</h3>
            <ul className="checklist">
              <li className="pass"><Icon name="checkCircle" size={16} /><span className="grow">You are 18 or over</span></li>
              <li className="pass"><Icon name="checkCircle" size={16} /><span className="grow">You are not on a sanctions list</span></li>
              <li className="pass"><Icon name="checkCircle" size={16} /><span className="grow">The country that issued your document</span></li>
              <li className="fail"><Icon name="xCircle" size={16} /><span className="grow">Never your name, document number or date of birth</span></li>
            </ul>
          </section>
          <section className="card card-p stack-s">
            <span className="ic-tile"><Icon name="layers" size={18} /></span>
            <h3>What is recorded on Stellar</h3>
            <p className="small muted">Three facts against your account in the policy contract: that it is verified, its tier, and its country. Authorities can only file warrants against accounts in their own country; this is how the contract checks that. One document verifies one account.</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
