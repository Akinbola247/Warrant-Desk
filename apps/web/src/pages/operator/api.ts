import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/client';

export interface OpOrg {
  id: string;
  kind: 'business' | 'authority' | 'custodian' | 'operator';
  legal_name: string;
  country: string;
  authority_kind: string | null;
  status: string;
  node_address: string | null;
  node_url: string | null;
  /** Council seat of the node this custodian activated, when it is one of the prepared nodes. */
  node_seat: number | null;
  members: number;
  verification: string | null;
  account: string | null;
  created_at: string;
}

export interface OpStatus {
  counts: { users: number; accounts: number; pending_accounts: number; verified: number; in_review: number; relayed_24h: number; fees_24h: string; rent_90d: string };
  archive: { stream: string; cursor: string | null; ledger: number | null; updated_at: string }[];
  signers: { kyc: boolean; operator: boolean; admin: boolean; complianceDesk: boolean; relayerChannels: number };
  integrations: { email: boolean; identityVerification: boolean; identityWebhook: boolean };
  /** Ledger upkeep: the entries nearest to expiring, as last checked. */
  upkeep: {
    running: boolean;
    watched: number;
    checkedAt: string | null;
    soonest: { kind: 'instance' | 'code' | 'data'; label: string; archived: boolean; days_left: number | null }[];
  };
}

export interface OnChain { tx: string; id?: number }

export interface BusinessReview {
  org_id: string;
  legal_name: string;
  country: string;
  business: { registrationNumber: string; registry: string; address: string; website?: string };
  submitted_at: string;
  submitted_by_name: string | null;
  submitted_by_email: string | null;
  submitter_verified: boolean;
  submitter_country: string | null;
}

export const useOpOrgs = () => useQuery({ queryKey: ['op-orgs'], queryFn: () => api<{ organizations: OpOrg[] }>('/operator/organizations') });
export const useOpStatus = () => useQuery({ queryKey: ['op-status'], queryFn: () => api<OpStatus>('/operator/status'), refetchInterval: 30_000 });
export const useOpAudit = () =>
  useQuery({ queryKey: ['op-audit'], queryFn: () => api<{ entries: { id: number; action: string; target: string | null; detail: unknown; at: string; actor_email: string | null }[] }>('/operator/audit') });
export interface PersonReview {
  user_id: string;
  name: string;
  email: string;
  country: string;
  submitted_at: string;
  joined_at: string;
}

export const useBusinessReviews = () =>
  useQuery({ queryKey: ['op-kyb'], queryFn: () => api<{ pending: BusinessReview[]; people: PersonReview[]; personMethod: 'self' | 'desk' }>('/operator/kyb'), refetchInterval: 30_000 });
