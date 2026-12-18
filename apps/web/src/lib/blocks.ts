import { useQuery } from '@tanstack/react-query';
import { api } from './client';

/** An authority's request that Warrant Desk block the account named in one of its warrants. */
export interface BlockRequest {
  id: string;
  warrantId: number;
  account: string;
  authorityOrgId: string;
  authority: string;
  reason: string;
  note: string | null;
  requestedBy: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  outcome: 'blocked' | 'declined' | 'withdrawn' | null;
  answer: string | null;
  tx: string | null;
}

/** The requests about one warrant, for the authority that filed it. */
export const useBlockRequests = (warrant: number | undefined, enabled = true) =>
  useQuery({
    queryKey: ['block-requests', warrant],
    queryFn: () => api<{ requests: BlockRequest[] }>(`/warrants/${warrant}/block-requests`).then((r) => r.requests),
    enabled: enabled && warrant !== undefined,
    refetchInterval: 30_000,
  });

/** Every request, for Warrant Desk staff: open ones first. */
export const useAllBlockRequests = (enabled = true) =>
  useQuery({
    queryKey: ['block-requests', 'all'],
    queryFn: () => api<{ requests: BlockRequest[] }>('/operator/block-requests').then((r) => r.requests),
    enabled,
    refetchInterval: 30_000,
  });

export const askToBlock = (warrant: number, reason: string, note: string) =>
  api<{ id: string }>(`/warrants/${warrant}/block-request`, { reason, ...(note ? { note } : {}) });

export const withdrawBlockRequest = (id: string) => api<{ withdrawn: true }>(`/block-requests/${id}/withdraw`, {});

export const decideBlockRequest = (id: string, d: { decision: 'block'; reason: string } | { decision: 'decline'; answer: string }) =>
  api<{ outcome: 'blocked' | 'declined'; tx?: string; already?: boolean }>(`/operator/block-requests/${id}`, d);

/** What the operator puts on the public record, before they edit it. */
export const publicReason = (r: Pick<BlockRequest, 'warrantId' | 'authority' | 'reason'>) => {
  const full = `Warrant #${r.warrantId} (${r.authority}): ${r.reason}`;
  return full.length <= 200 ? full : `Warrant #${r.warrantId}: ${r.reason}`.slice(0, 200);
};
