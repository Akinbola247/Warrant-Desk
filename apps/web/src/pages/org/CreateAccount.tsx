import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import type { OrgContext } from '../../lib/useOrg';
import { Btn, Empty, ErrorNote, toast, useAction } from '../../ui/kit';

/** An organization without an account can do nothing yet. Whoever creates it becomes its first signer. */
export function CreateAccount({ ctx }: { ctx: OrgContext }) {
  const qc = useQueryClient();
  const create = useAction(async () => {
    await api(`/orgs/${ctx.org.id}/account`, {});
    await Promise.all([qc.invalidateQueries({ queryKey: ['me'] }), qc.invalidateQueries({ queryKey: ['org', ctx.org.id] })]);
    toast('The account is being created. This takes under a minute.');
  });
  return (
    <>
      <Empty
        icon="org" title={`${ctx.org.legal_name} has no account yet`}
        action={ctx.isAdmin && <Btn kind="pri" first="orgacct" busy={create.busy} onClick={() => create.run()}>{create.busy ? 'Creating…' : 'Create the account'}</Btn>}
      >
        {ctx.isAdmin
          ? 'Your passkey becomes its first signer, and you decide who else can sign. Agree on that person before you create it.'
          : 'An owner or admin creates it. That person then decides who can sign.'}
      </Empty>
      <ErrorNote error={create.error} />
    </>
  );
}
