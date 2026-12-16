import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/client';
import { useOrg } from '../../lib/queries';
import { useOrgContext } from '../../lib/useOrg';
import { ago } from '../../lib/format';
import { Banner, Copy, Empty, ErrorNote, Field, Icon, Loading, Note, PageHead, Spinner, Tag, VSteps, useAction } from '../../ui/kit';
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
  const { seat } = useSeat(ctx);
  const o = detail.data?.organization;
  const offer = detail.data?.offeredNode ?? null;
  const [address, setAddress] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!o) return;
    setAddress(o.node_address || offer?.address || '');
    setUrl(o.node_url || offer?.url || '');
  }, [o, offer]);

  const status = useQuery({
    queryKey: ['node-status', o?.node_url],
    enabled: Boolean(o?.node_url),
    refetchInterval: 15_000,
    retry: false,
    queryFn: async () => {
      const r = await fetch(`${o!.node_url}/status`);
      if (!r.ok) throw new Error(`the node answered ${r.status}`);
      return (await r.json()) as NodeStatus;
    },
  });
  const save = useAction(async () => {
    await api(`/orgs/${ctx!.org.id}/node`, { address: address.trim(), url: url.trim() }, 'PUT');
    await Promise.all([qc.invalidateQueries({ queryKey: ['org', ctx!.org.id] }), qc.invalidateQueries({ queryKey: ['council'] })]);
  });

  if (!ctx) return <Empty icon="lock" title="Not a member">You are not a member of this organization.</Empty>;
  if (detail.isLoading) return <Loading />;
  const s = status.data;
  const seatNodeMismatch = seat && o?.node_address && seat.custodian?.node !== o.node_address;
  const addrOk = /^G[A-Z2-7]{55}$/.test(address.trim());
  const urlOk = /^https?:\/\/\S+$/.test(url.trim());
  const dirty = address.trim() !== (o?.node_address ?? '') || url.trim() !== (o?.node_url ?? '');
  const registered = Boolean(o?.node_address && o?.node_url);
  const nodeSeat = detail.data?.nodeSeat ?? offer?.seat ?? null;
  const online = Boolean(s) && !status.isError;

  return (
    <div className="stack-l">
      <PageHead
        title="Node"
        sub="Your node holds your share of the auditor key. Activate the node prepared for you. Once the operator seats this organization, the node joins the council on its own."
        meta={!o?.node_url ? <Tag tone="mut">Not activated</Tag> : status.isError ? <Tag tone="bad" icon="xCircle">Unreachable</Tag> : s ? <Tag tone="ok" icon="checkCircle">Online</Tag> : <Tag tone="mut">Checking…</Tag>}
      />

      {seatNodeMismatch && <Banner tone="bad" icon="alert" title="Your seat records a different node">The registry has node {seat!.custodian!.node} for seat {seat!.seat}. The address below is not it, so this node cannot act for your seat.</Banner>}
      {o?.node_url && status.isError && <Banner tone="bad" icon="server" title="The node does not answer">{String((status.error as Error)?.message ?? 'Unknown error')}. Check that it runs and that {o.node_url}/status is reachable over HTTPS.</Banner>}

      {online && s && (
        <section className="card">
          <div className="card-h"><div className="grow"><h3>Live status</h3><p>Refreshed every 15 seconds from {o?.node_url}</p></div></div>
          <div className="card-b health">
            <div><span className="k"><Icon name="key" size={14} />Key share</span><span className="v">{s.share ? `Epoch ${s.share.epoch}` : 'None yet'}</span><span className="xs muted mono">{s.share ? `${s.share.publicShare.slice(0, 18)}…` : 'Waits for key generation'}</span></div>
            <div><span className="k"><Icon name="activity" size={14} />Key generation</span><span className="v">{s.pending ? (s.pending.posted ? 'Share posted' : 'In progress') : 'Idle'}</span><span className="xs muted">{s.pending ? `Round ${s.pending.round}` : s.round ? `Last round ${s.round}` : 'No round yet'}</span></div>
            <div><span className="k"><Icon name="layers" size={14} />Indexed events</span><span className="v">{s.index.events.toLocaleString()}</span><span className="xs muted">Ledger {s.index.ledger.toLocaleString()}{s.index.syncedAt ? ` · synced ${ago(s.index.syncedAt)}` : ''}</span></div>
            <div><span className="k"><Icon name="docCheck" size={14} />Disclosures made</span><span className="v">{s.disclosures}</span><span className="xs muted">Partial decryptions for approved warrants</span></div>
          </div>
          <div className="card-f row-s">Seat {s.seat} · node <span className="mono">{s.node.slice(0, 6)}…{s.node.slice(-6)}</span><Copy value={s.node} /></div>
        </section>
      )}

      <div className="split">
        <section className="card">
          <div className="card-h"><div className="grow"><h3>{registered ? 'Active node' : 'Your node'}</h3><p>{registered ? 'The operator can seat your organization with this node.' : 'These details are already filled in. Activate the node to claim it.'}</p></div></div>
          <form
            className="card-b stack"
            onSubmit={(e) => {
              e.preventDefault();
              save.run();
            }}
          >
            {nodeSeat && <Note tone="info">This node acts for council seat {nodeSeat}. After you activate it, the operator seats this organization in seat {nodeSeat}. That seat is live immediately.</Note>}
            <Field label="Node address" htmlFor="node-addr">
              <input id="node-addr" className="in mono" value={address} readOnly placeholder="Waiting for a node" spellCheck={false} />
            </Field>
            <Field label="Public URL" htmlFor="node-url">
              <input id="node-url" className="in" value={url} readOnly placeholder="Waiting for a node" />
            </Field>
            {!offer && !registered && <Note tone="warn">Every prepared node is already activated. Ask the operator before another custodian can join.</Note>}
            {ctx.isAdmin && !registered ? (
              <div className="row-s"><button className="btn pri" disabled={save.busy || !addrOk || !urlOk || !dirty}>{save.busy && <Spinner />}{save.busy ? 'Activating…' : 'Activate node'}</button></div>
            ) : !ctx.isAdmin && !registered ? <Note tone="mut">Only an owner or admin can activate the node.</Note> : null}
            <ErrorNote error={save.error} />
          </form>
        </section>

        <aside className="card">
          <div className="card-h"><h3>Set up</h3></div>
          <div className="card-b">
            <VSteps
              steps={[
                { title: 'Activate your node', state: registered ? 'done' : 'now', body: 'Claims the node prepared for this organization.' },
                { title: 'Get seated', state: seat ? 'done' : registered ? 'now' : 'todo', body: seat ? `Seat ${seat.seat} is live. Nothing further to accept.` : 'The operator seats this organization. The seat is live immediately.' },
                { title: 'Join key generation', state: s?.share ? 'done' : seat ? 'now' : 'todo', body: 'Automatic once all three seats are filled.' },
              ]}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
