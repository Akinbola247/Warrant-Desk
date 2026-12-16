/** Server state, cached and shared between screens. */
import { useQuery } from '@tanstack/react-query';
import { ApiError, api, type Me, type Verification } from './client';

export interface Warrant {
  id: number;
  requester: string;
  requesterName?: string;
  kind: 'tax_authority' | 'financial_regulator' | 'court' | 'law_enforcement';
  subject: { named?: string; sealed?: string };
  revealed?: string;
  violation: boolean;
  from: number;
  to: number;
  embargoUntil: number;
  docHash: string;
  reference: string;
  deliveryKey: string;
  status: 'pending' | 'approved' | 'rejected' | 'disclosed' | 'withdrawn' | 'expired';
  votes: { seat: number; approve: boolean; note: string; at: string }[];
  attestations: { seat: number; scopeHash: string; partialsHash: string; eventCount: number; at: string; tx: string }[];
  refusals: { seat: number; code: number; reason: string; note: string; at: string }[];
  filedAt: string;
  filedTx: string;
  expiresAt?: number;
  disclosedAt?: string;
  eventCount?: number;
  scopeHash?: string;
}

export interface Requester {
  account: string;
  name: string;
  kind: Warrant['kind'];
  country: string;
  status: 'active' | 'suspended';
  accreditedAt: string;
  suspension?: string;
}

export interface Seat {
  seat: number;
  custodian: { account: string; node: string; name: string; independent: boolean; accepted: boolean; key_share?: string } | null;
  nodeUrl: string | null;
  orgId: string | null;
}

export interface Council {
  phase: 'forming' | 'active' | 'resharing';
  epoch: number;
  auditorKey: string | null;
  /** Seconds between approval and execution. Accreditation is 0 on the demo deployment. */
  delays: { scopeChange: number; accreditation: number; custodianChange: number };
  seats: Seat[];
}

export interface Proposal {
  id: number;
  proposer: string;
  action: unknown;
  status: 'open' | 'queued' | 'executed' | 'rejected' | 'cancelled';
  votes: { seat: number; approve: boolean; note: string; at: string }[];
  nomineeAccepted: boolean;
  executableAt?: number;
  createdAt: string;
}

export interface LogEntry {
  id: string;
  name: string;
  contract: string;
  at: string;
  ledger: number;
  tx: string;
  fields: Record<string, unknown>;
}

export interface Refusal {
  id: number;
  requester: string;
  requesterName?: string;
  code: number;
  reason: string;
  byNode: boolean;
  seat?: number;
  warrant?: number;
  note?: string;
  at: string;
  tx: string;
}

export interface Notice {
  id: string;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

export interface OrgDetail {
  organization: { id: string; kind: string; legal_name: string; country: string; authority_kind: string | null; status: string; node_address: string | null; node_url: string | null };
  /** The running node this custodian should activate, when one is still free. */
  offeredNode: { address: string; url: string; seat: number } | null;
  /** Council seat of the activated node, or of the node offered before activation. */
  nodeSeat: number | null;
  members: { id: string; name: string; email: string; role: string; created_at: string }[];
  invitations: { id: string; email: string; role: string; created_at: string; expires_at: string; accepted_at: string | null }[];
  account: { address: string; status: 'pending' | 'deployed' | 'failed'; deploy_tx: string | null; key_data: string } | null;
  verification: Verification;
  /** True once verification is finished and the legal name can no longer change. */
  nameLocked: boolean;
}

/** The signed-in person, or `null` when signed out. */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<Me>('/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 15_000,
    // Accounts deploy in the background: poll while one is pending.
    refetchInterval: (q) => (q.state.data?.accounts.some((a) => a.status === 'pending') ? 3000 : false),
  });
}

const get = <T,>(key: unknown[], path: string, refetchInterval?: number) =>
  useQuery({ queryKey: key, queryFn: () => api<T>(path), refetchInterval });

export const useWarrants = () => get<{ warrants: Warrant[] }>(['warrants'], '/public/warrants', 20_000);
export const useRequesters = () => get<{ requesters: Requester[] }>(['requesters'], '/public/requesters');
export const useCouncil = () => get<Council>(['council'], '/public/council', 30_000);
export const useProposals = () => get<{ proposals: Proposal[] }>(['proposals'], '/public/proposals', 20_000);
export const useRefusals = () => get<{ refusals: Refusal[] }>(['refusals'], '/public/refusals');
export const useDenyList = () => get<{ accounts: { account: string; reason: string; at: string; tx: string }[] }>(['deny'], '/public/deny-list');
export const useRules = () => get<{ profiles: Record<string, unknown>; countries: Record<string, string> }>(['rules'], '/public/rules');
export const useLog = () => get<{ entries: LogEntry[] }>(['log'], '/public/log?limit=200', 20_000);
export const useNotices = () => get<{ notifications: Notice[] }>(['notices'], '/me/notifications', 30_000);
export const useMyWarrants = () => get<{ warrants: Warrant[] }>(['my-warrants'], '/me/warrants', 30_000);
export const useOrg = (id: string) => get<OrgDetail>(['org', id], `/orgs/${id}`);
