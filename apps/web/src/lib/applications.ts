/**
 * Joining Warrant Desk: a business set up by its owner, and the applications
 * authorities and custodians send for Warrant Desk to check.
 */
import { useQuery } from '@tanstack/react-query';
import { api } from './client';

export type ApplicationKind = 'authority' | 'custodian';
export type ApplicationStatus = 'draft' | 'sent' | 'correction' | 'approved' | 'declined' | 'withdrawn';
export type AuthorityKind = 'tax_authority' | 'financial_regulator' | 'court' | 'law_enforcement';

export interface ApplicationEvent { at: string; action: 'created' | 'sent' | 'opened' | 'correction' | 'approved' | 'declined' | 'withdrawn'; note: string | null; by: string; applicant: boolean }

export interface Application {
  id: string;
  orgId: string | null;
  kind: ApplicationKind;
  status: ApplicationStatus;
  legalName: string;
  country: string;
  authorityKind: AuthorityKind | null;
  registrationNumber: string | null;
  website: string | null;
  independent: boolean | null;
  independenceNote: string | null;
  position: string;
  workEmail: string | null;
  message: string | null;
  sentAt: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MyApplication extends Application { papers: number; events: ApplicationEvent[] }

export interface QueuedApplication extends Application {
  applicant: { name: string | null; email: string };
  papers: number;
  openedAt: string | null;
  openedBy: string | null;
}

export interface ReviewedApplication extends MyApplication {
  applicant: {
    id: string;
    name: string | null;
    email: string;
    signedUpAt: string;
    identity: { status: string; country: string | null; at: string | null; by?: string };
    organizations: { name: string; kind: string; role: string }[];
    emailMatchesSite: boolean;
  };
  sameCountryAuthorities: number | null;
  mine: boolean;
}

export interface ApplicationInput {
  kind: ApplicationKind;
  legalName: string;
  country: string;
  authorityKind?: AuthorityKind;
  registrationNumber?: string;
  website?: string;
  independent?: boolean;
  independenceNote?: string;
  position: string;
  workEmail?: string;
}

export const EDITABLE: ApplicationStatus[] = ['draft', 'correction'];

export const AUTHORITY_KINDS: [AuthorityKind, string][] = [
  ['tax_authority', 'Tax authority'],
  ['financial_regulator', 'Financial regulator'],
  ['court', 'Court'],
  ['law_enforcement', 'Law enforcement'],
];
export const authorityKindName = (k: string | null) => AUTHORITY_KINDS.find(([v]) => v === k)?.[1] ?? 'Authority';
export const kindName = (k: ApplicationKind) => (k === 'authority' ? 'Authority' : 'Custodian');

/** How each status reads, for the applicant and for staff. */
export const STATUS: Record<ApplicationStatus, { mine: string; staff: string; tone: 'mut' | 'info' | 'warn' | 'ok' | 'bad' }> = {
  draft: { mine: 'Not sent yet', staff: 'Draft', tone: 'mut' },
  sent: { mine: 'Being checked', staff: 'Waiting for us', tone: 'info' },
  correction: { mine: 'One correction needed', staff: 'Correction asked', tone: 'warn' },
  approved: { mine: 'Approved', staff: 'Approved', tone: 'ok' },
  declined: { mine: 'Not approved', staff: 'Declined', tone: 'bad' },
  withdrawn: { mine: 'Withdrawn', staff: 'Withdrawn', tone: 'mut' },
};

export const useMyApplications = (enabled = true) =>
  useQuery({ queryKey: ['applications'], enabled, queryFn: () => api<{ applications: Application[] }>('/me/applications').then((r) => r.applications), refetchInterval: 60_000 });

export const useMyApplication = (id: string | undefined) =>
  useQuery({ queryKey: ['application', id], enabled: Boolean(id), queryFn: () => api<{ application: MyApplication }>(`/applications/${id}`).then((r) => r.application), refetchInterval: 30_000 });

export const useApplicationQueue = (enabled = true) =>
  useQuery({
    queryKey: ['op-applications'],
    enabled,
    queryFn: () => api<{ applications: QueuedApplication[]; counts: Record<string, number> }>('/operator/applications'),
    refetchInterval: 30_000,
  });

export const useReviewedApplication = (id: string | undefined) =>
  useQuery({ queryKey: ['op-application', id], enabled: Boolean(id), queryFn: () => api<{ application: ReviewedApplication }>(`/operator/applications/${id}`).then((r) => r.application) });

export const createBusiness = (legalName: string, country: string) => api<{ id: string }>('/orgs', { legalName, country });
export const createApplication = (a: ApplicationInput) => api<{ id: string; orgId: string }>('/applications', a);
export const updateApplication = (id: string, a: ApplicationInput) => api(`/applications/${id}`, a, 'PUT');
export const sendApplication = (id: string) => api(`/applications/${id}/send`, {});
export const withdrawApplication = (id: string) => api(`/applications/${id}/withdraw`, {});
export const decideApplication = (id: string, outcome: 'approve' | 'correct' | 'decline', message?: string) =>
  api<{ orgId: string | null }>(`/operator/applications/${id}/decision`, { outcome, ...(message?.trim() ? { message: message.trim() } : {}) });
