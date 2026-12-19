-- Organizations that apply to join, and businesses that set themselves up.
--
-- A business needs no application: anyone signed in creates one and owns it.
-- An authority or a custodian applies first. The application holds an
-- organization in status 'applied', with nobody in it yet, so that its papers
-- can be encrypted and attached to it the usual way (kind 'authority', or the
-- new kind 'custodian'). Approving makes the applicant its owner and moves it
-- to 'onboarding'. Declining or withdrawing deletes it, papers and all.
alter table organizations drop constraint organizations_status_check;
alter table organizations add constraint organizations_status_check
  check (status in ('applied', 'onboarding', 'active', 'suspended', 'closed'));

alter table documents drop constraint documents_kind_check;
alter table documents add constraint documents_kind_check
  check (kind in ('order', 'business', 'authority', 'custodian'));

create table applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  -- The organization it would become; gone once declined or withdrawn.
  org_id uuid references organizations(id) on delete set null,
  kind text not null check (kind in ('authority', 'custodian')),
  legal_name text not null,
  country char(2) not null,
  authority_kind text check (authority_kind in ('tax_authority', 'financial_regulator', 'court', 'law_enforcement')),
  registration_number text,
  website text,
  -- A custodian's own claim; the seat's flag is set by the operator when seating.
  independent boolean,
  independence_note text,
  position text not null,
  work_email citext,
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'correction', 'approved', 'declined', 'withdrawn')),
  -- Warrant Desk's latest message to the applicant: a correction asked for, or a reason.
  message text,
  sent_at timestamptz,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'authority') = (authority_kind is not null))
);
create index on applications(user_id);
create index on applications(status);
create unique index on applications(org_id) where org_id is not null;

-- What happened to an application, for both sides to read.
create table application_events (
  id bigserial primary key,
  application_id uuid not null references applications(id) on delete cascade,
  at timestamptz not null default now(),
  actor uuid references users(id) on delete set null,
  action text not null check (action in ('created', 'sent', 'opened', 'correction', 'approved', 'declined', 'withdrawn')),
  note text
);
create index on application_events(application_id);
