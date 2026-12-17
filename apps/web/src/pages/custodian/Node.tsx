import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { ago } from '../../lib/format';
import { useOrg } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { AccountLink, Btn, Empty, ErrorNote, Failed, Head, KV, Loading, Note, Sec, Term, Track, toast, useAction } from '../../ui/kit';
import { NotFound } from '../../ui/shell';
import { useSeat } from './common';

interface NodeStatus {
  seat: number;
  node: string;
  registry: string;
  round: string | null;
  share: { epoch: number; publicShare: string } | null;
  pending: { round: string; epoch: number; posted: boolean } | null;
  disclosures: number;
  index: { events: number; ledger: number; syncedAt: number };
}

export default function Node() {
  const ctx = useOrgContext();
  const qc = useQueryClient();
  const detail = useOrg(ctx?.org.id ?? '');
  const { seat, council } = useSeat(ctx);
  const o = detail.data?.organization;
  const offer = detail.data?.offeredNode ?? null;
  const status = useQuery({
    queryKey: ['node-status', o?.node_url],
    enabled: Boolean(o?.node_url),
    refetchInterval: 15_000,
    retry: 1,
    queryFn: async () => {
      const r = await fetch(`${o!.node_url}/status`);
      if (!r.ok) throw new Error(`The node answered with an error (${r.status})`);
      return (await r.json()) as NodeStatus;
    },
  });
  const activate = useAction(async () => {
    await api(`/orgs/${ctx!.org.id}/node`, { address: offer!.address, url: offer!.url }, 'PUT');
    await Promise.all([qc.invalidateQueries({ queryKey: ['org', ctx!.org.id] }), qc.invalidateQueries({ queryKey: ['council'] })]);
    toast('Your node is linked to your organization');
  });

  if (!ctx) return <NotFound />;
  const head = <Head title="Node" sub={<>The computer that keeps {ctx.org.legal_name}’s <Term k="share">key share</Term> and answers approved warrants.</>} />;
  if (detail.isPending) return <>{head}<Loading lines={5} /></>;
  if (!o) return <>{head}<Failed what="Your node could not be loaded" retry={() => detail.refetch()} /></>;

  const linked = Boolean(o.node_address && o.node_url);
  if (!linked) {
    if (!offer) return <>{head}<Empty icon="server" title="No node is free for you yet">Every prepared node is already in use. Ask Warrant Desk to prepare one for {ctx.org.legal_name}.</Empty></>;
    return (
      <>
        {head}
        <Empty icon="server" title="Your node is ready to switch on" action={ctx.isAdmin && <Btn kind="pri" busy={activate.busy} onClick={() => activate.run()}>{activate.busy ? 'Switching on…' : 'Switch on'}</Btn>}>Warrant Desk has already prepared it, for council seat {offer.seat}. Switching it on links it to {ctx.org.legal_name}. This can be done once.{!ctx.isAdmin && ' An owner or admin does this.'}</Empty>
        <ErrorNote error={activate.error} />
        <KV rows={[['Address', <AccountLink id={offer.address} />], ['Web address', <code>{offer.url}</code>]]} />
      </>
    );
  }

  const s = status.data;
  const down = status.isError;
  const c = council.data;
  const mismatch = seat?.custodian && seat.custodian.node !== o.node_address;
  const version = s?.share?.epoch;
  const behind = Boolean(s && c?.phase === 'active' && seat && version !== c.epoch);
  const again = <Btn sm busy={status.isFetching} onClick={() => status.refetch()}>Check again</Btn>;
  const top = mismatch ? <Note tone="bad" title="Your seat is linked to a different node">The public record has another node for seat {seat.seat}, so this one cannot act for you. Contact Warrant Desk. It takes a custodian vote to change it.</Note>
    : down ? <Note tone="bad" title="We can’t reach your node" action={again}>Approved warrants can still be opened with the other two custodians, but if one more goes offline, none can. Ask whoever runs the machine to check that it is on and reachable from the internet. If it works for others, check this browser’s connection.</Note>
      : !s ? <Loading lines={2} />
        : !seat ? <Note tone="info" title="Switched on. Waiting for a seat">{c?.phase === 'forming' ? 'Warrant Desk gives your organization its seat next. Nothing for you to do.' : 'A seat change takes a vote by the current custodians. Nothing for you to do.'}</Note>
          : c?.phase === 'forming' ? <Note tone="info" title="Switched on. Waiting for the other custodians">The key is created automatically once all three seats are filled. Nothing for you to do.</Note>
            : c?.phase === 'resharing' ? <Note tone="info" title="Your node is getting its new key share">This is automatic. Keep it online until it is done.</Note>
              : behind ? <Note tone="warn" title="Your node has an old key version" action={again}>{version ? `It is on version ${version} and the council is on version ${c?.epoch}` : 'It has no key share yet'}, so it cannot answer warrants. It normally catches up by itself within a few minutes. If it does not, restart it.</Note>
                : <Note tone="ok" title="Your node is working">It is online and holds the current key share.{s.index.syncedAt ? ` Last read Stellar ${ago(s.index.syncedAt)}.` : ''}</Note>;

  return (
    <>
      {head}
      <div data-tour="nodestat">{top}</div>
      {(!seat || !version) && (
        <Track steps={[
          { title: 'Switch on your node', detail: 'Done', state: 'done' },
          { title: 'Take a seat', detail: seat ? `Seat ${seat.seat}` : 'No action for you', state: seat ? 'done' : 'now' },
          { title: 'Get your key share', detail: version ? 'Done' : 'Automatic', state: version ? 'done' : seat ? 'now' : 'todo' },
        ]} />
      )}
      <Sec title="Readings" sub="For whoever looks after the machine. Refreshed every 15 seconds.">
        <KV rows={[
          ['Address', <AccountLink id={o.node_address!} />],
          ['Web address', <code>{o.node_url}</code>],
          detail.data?.nodeSeat ? ['Prepared for seat', detail.data.nodeSeat] : null,
          s ? [<Term k="version">Key version</Term>, `${version ?? 'None yet'}${c?.phase === 'active' && version !== c.epoch ? `, council is on ${c.epoch}` : ''}`] : null,
          s?.share ? ['Key share, public half', <code title={s.share.publicShare}>{s.share.publicShare.slice(0, 24)}…</code>] : null,
          s ? ['Making a new share', s.pending ? `${s.pending.posted ? 'Sent, waiting for the others' : 'In progress'}, round ${s.pending.round}` : s.round ? `No. Last round ${s.round}` : 'No'] : null,
          s ? ['Stellar events read', `${s.index.events.toLocaleString('en-GB')}, up to ledger ${s.index.ledger.toLocaleString('en-GB')}`] : null,
          s ? ['Warrants answered', s.disclosures] : null,
          down ? ['Last error', String((status.error as Error)?.message ?? status.error)] : null,
        ]} />
      </Sec>
    </>
  );
}
