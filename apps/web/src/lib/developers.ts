/** The developer console's data: apps, keys, accounts, events and webhooks. */
import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export type AppRole = 'owner' | 'admin' | 'viewer';
export type AppStatus = 'active' | 'suspended' | 'closed';

export interface DevAppSummary {
  id: string;
  name: string;
  status: AppStatus;
  status_reason: string | null;
  created_at: string;
  role: AppRole;
  accounts: number;
}

export interface DevKey {
  id: string;
  kind: 'publishable' | 'secret';
  hint: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** Publishable keys only: they are public. */
  token: string | null;
}

export interface DevAppDetail {
  app: { id: string; name: string; status: AppStatus; status_reason: string | null; allowed_origins: string[]; created_at: string; updated_at: string };
  role: AppRole;
  keys: DevKey[];
  stats: { accounts: number; ready: number; transactions: number; fees: string; endpoints: number; failed_deliveries: number };
}

/** A key as it is shown once, when made or rolled. */
export interface NewKey { id: string; kind: DevKey['kind']; hint: string; label: string | null; token: string }

export interface DevMember { user_id: string; name: string; email: string; role: AppRole; added_at: string }

export interface DevAccount {
  address: string;
  reference: string | null;
  status: 'pending' | 'deployed' | 'failed';
  deploy_tx: string | null;
  deployed_at: string | null;
  last_error: string | null;
  created_at: string;
  payments_enabled: boolean;
}

export interface DevEvent { id: string; type: string; created: string; app: string; livemode: boolean; data: Record<string, unknown> }

export interface DevEndpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  created_at: string;
  last: { status: 'pending' | 'succeeded' | 'failed'; at: string; code: number | null } | null;
}

export interface DevDelivery {
  id: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  next_attempt_at: string | null;
  response_status: number | null;
  response_body: string | null;
  error: string | null;
  created_at: string;
  delivered_at: string | null;
  event_id: string;
  type: string;
  account: string | null;
}

export interface DevUsage { days: { day: string; ok: number; failed: number; fees: string }[]; kinds: { fn: string; n: number }[] }

export interface StaffApp {
  id: string;
  name: string;
  status: AppStatus;
  status_reason: string | null;
  created_at: string;
  allowed_origins: string[];
  owner_name: string | null;
  owner_email: string | null;
  accounts: number;
  transactions: number;
}

const base = (id: string) => `/developer/apps/${id}`;

export const useDevApps = () => useQuery({ queryKey: ['dev-apps'], queryFn: () => api<{ apps: DevAppSummary[] }>('/developer/apps') });
export const useDevApp = (id: string) => useQuery({ queryKey: ['dev-app', id], queryFn: () => api<DevAppDetail>(base(id)) });
export const useEventTypes = () => useQuery({ queryKey: ['dev-event-types'], staleTime: Infinity, queryFn: () => api<{ types: Record<string, string> }>('/developer/event-types') });
export const useDevMembers = (id: string) => useQuery({ queryKey: ['dev-members', id], queryFn: () => api<{ members: DevMember[] }>(`${base(id)}/members`) });
export const useDevUsage = (id: string) => useQuery({ queryKey: ['dev-usage', id], queryFn: () => api<DevUsage>(`${base(id)}/usage`) });
export const useDevEndpoints = (id: string) =>
  useQuery({ queryKey: ['dev-endpoints', id], refetchInterval: 15_000, queryFn: () => api<{ endpoints: DevEndpoint[] }>(`${base(id)}/webhooks`) });
export const useDevDeliveries = (id: string, wid: string | null) =>
  useQuery({ queryKey: ['dev-deliveries', id, wid], enabled: Boolean(wid), refetchInterval: 10_000, queryFn: () => api<{ deliveries: DevDelivery[] }>(`${base(id)}/webhooks/${wid}/deliveries`) });

const qs = (q: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const devAccounts = (id: string, q: { q?: string; after?: string; limit?: number }) => api<{ accounts: DevAccount[] }>(`${base(id)}/accounts${qs(q)}`);
export const devEvents = (id: string, q: { type?: string; account?: string; after?: string; limit?: number }) => api<{ events: DevEvent[] }>(`${base(id)}/events${qs(q)}`);

export const devApi = {
  create: (name: string, allowedOrigins: string[]) => api<{ app: DevAppDetail['app']; publishableKey: string; secretKey: string }>('/developer/apps', { name, allowedOrigins }),
  update: (id: string, change: { name?: string; allowedOrigins?: string[] }) => api<{ ok: true }>(base(id), change, 'PATCH'),
  close: (id: string) => api<{ ok: true }>(`${base(id)}/close`, {}),
  createKey: (id: string, kind: DevKey['kind'], label?: string) => api<NewKey>(`${base(id)}/keys`, { kind, label }),
  revokeKey: (id: string, keyId: string) => api<{ ok: true }>(`${base(id)}/keys/${keyId}/revoke`, {}),
  rollKey: (id: string, keyId: string) => api<NewKey>(`${base(id)}/keys/${keyId}/roll`, {}),
  addMember: (id: string, email: string, role: 'admin' | 'viewer') => api<{ userId: string; name: string }>(`${base(id)}/members`, { email, role }),
  setRole: (id: string, userId: string, role: 'admin' | 'viewer') => api<{ ok: true }>(`${base(id)}/members/${userId}`, { role }, 'PUT'),
  removeMember: (id: string, userId: string) => api<{ ok: true }>(`${base(id)}/members/${userId}`, undefined, 'DELETE'),
  addEndpoint: (id: string, url: string, events: string[], description?: string) => api<DevEndpoint>(`${base(id)}/webhooks`, { url, events, description }),
  updateEndpoint: (id: string, wid: string, change: { url?: string; events?: string[]; description?: string | null; enabled?: boolean }) =>
    api<{ ok: true }>(`${base(id)}/webhooks/${wid}`, change, 'PATCH'),
  removeEndpoint: (id: string, wid: string) => api<{ ok: true }>(`${base(id)}/webhooks/${wid}`, undefined, 'DELETE'),
  secret: (id: string, wid: string) => api<{ secret: string }>(`${base(id)}/webhooks/${wid}/secret`),
  rollSecret: (id: string, wid: string) => api<{ secret: string }>(`${base(id)}/webhooks/${wid}/roll-secret`, {}),
  test: (id: string, wid: string) => api<{ status: string; responseStatus: number | null; error: string | null }>(`${base(id)}/webhooks/${wid}/test`, {}),
  retry: (id: string, did: string) => api<{ status: string; responseStatus: number | null; error: string | null }>(`${base(id)}/deliveries/${did}/retry`, {}),
};

export const useStaffApps = (enabled: boolean) => useQuery({ queryKey: ['staff-dev-apps'], enabled, queryFn: () => api<{ apps: StaffApp[] }>('/operator/developer-apps') });
export const staffSetStatus = (id: string, op: 'suspend' | 'resume', reason?: string) => api<{ ok: true }>(`/operator/developer-apps/${id}/${op}`, reason ? { reason } : {});

/** Where outside products reach this deployment's API. */
export const apiUrl = () => `${window.location.origin}/api`;

export const ROLE_LABEL: Record<AppRole, string> = { owner: 'Owner', admin: 'Admin', viewer: 'Viewer' };
export const ROLE_ABOUT: Record<AppRole, string> = {
  owner: 'Everything, including the team and closing the app',
  admin: 'Keys, webhooks and settings',
  viewer: 'Reads accounts, events and usage',
};

/** What a relayed contract function is, in words. */
export const FN_LABEL: Record<string, string> = {
  create: 'Accounts created',
  register: 'Private payments turned on',
  deposit: 'Money moved in',
  merge: 'Incoming accepted',
  confidential_transfer: 'Private payments',
  withdraw: 'Withdrawals',
};
