-- Warrant Desk operator database.

create extension if not exists citext;
create extension if not exists pgcrypto;

-- People who sign in. Sign-in is by passkey only.
create table users (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  email_verified_at timestamptz,
  name text not null,
  created_at timestamptz not null default now()
);

create table passkeys (
  credential_id text primary key,              -- base64url
  user_id uuid not null references users(id) on delete cascade,
  public_key bytea not null,
  counter bigint not null default 0,
  transports text[] not null default '{}',
  device_type text not null,
  backed_up boolean not null,
  label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index on passkeys(user_id);

create table sessions (
  token_hash bytea primary key,                -- sha256 of the cookie value
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip inet,
  user_agent text
);
create index on sessions(user_id);

-- WebAuthn challenges, single use.
create table challenges (
  id uuid primary key default gen_random_uuid(),
  challenge text not null,
  purpose text not null check (purpose in ('register', 'login', 'add_passkey')),
  user_id uuid references users(id) on delete cascade,
  email citext,
  name text,
  invitation_id uuid,
  expires_at timestamptz not null
);

-- One-time codes proving control of an email address before sign-up.
create table email_codes (
  id uuid primary key default gen_random_uuid(),
  email citext not null,
  code_hash bytea not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index on email_codes(email);

-- Businesses, authorities, custodians and the operator itself.
create table organizations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('business', 'authority', 'custodian', 'operator')),
  legal_name text not null,
  country char(2) not null,
  -- Authority detail, mirrored from the registry once accredited.
  authority_kind text check (authority_kind in ('tax_authority', 'financial_regulator', 'court', 'law_enforcement')),
  status text not null default 'onboarding' check (status in ('onboarding', 'active', 'suspended', 'closed')),
  created_at timestamptz not null default now()
);

create table memberships (
  user_id uuid not null references users(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'officer', 'member')),
  created_at timestamptz not null default now(),
  primary key (user_id, org_id)
);

-- The operator onboards authorities, custodians and its own staff by invitation.
create table invitations (
  id uuid primary key default gen_random_uuid(),
  email citext not null,
  org_id uuid references organizations(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'officer', 'member')),
  token_hash bytea not null unique,
  invited_by uuid references users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

-- Identity checks (KYC for people, KYB for businesses) and their on-chain record.
create table verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete cascade,
  org_id uuid references organizations(id) on delete cascade,
  provider text not null default 'sumsub',
  external_user_id text not null unique,       -- our id as the provider knows it
  applicant_id text unique,                    -- the provider's id
  level_name text not null,
  status text not null default 'not_started'
    check (status in ('not_started', 'pending', 'on_hold', 'approved', 'retry', 'rejected')),
  tier text check (tier in ('basic', 'full')),
  country char(2),
  review jsonb,                                -- last provider review result
  account text,                                -- Stellar address recorded on-chain
  onchain_tx text,
  onchain_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((user_id is null) <> (org_id is null))
);

-- Stellar accounts held by a user or an organization.
create table accounts (
  address text primary key,
  user_id uuid references users(id) on delete set null,
  org_id uuid references organizations(id) on delete set null,
  label text,
  created_at timestamptz not null default now()
);
create index on accounts(user_id);
create index on accounts(org_id);

-- Event archive: every event of every Warrant Desk contract, kept forever.
create table events (
  id text primary key,                         -- RPC event id, sorts in ledger order
  contract_id text not null,
  ledger int not null,
  closed_at timestamptz not null,
  tx_hash text not null,
  name text not null,
  topics_xdr text[] not null,
  value_xdr text not null,
  payload_xdr text,                            -- proof payload of the operation, if any
  data jsonb not null                          -- decoded, for queries and display
);
create index on events(contract_id, id);
create index on events(name);

create table event_accounts (
  event_id text not null references events(id) on delete cascade,
  account text not null,
  primary key (account, event_id)
);

create table sync_state (
  stream text primary key,
  cursor text,
  ledger int,
  updated_at timestamptz not null default now()
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  event_id text references events(id),
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  read_at timestamptz,
  unique (user_id, kind, event_id)
);
create index on notifications(user_id, created_at desc);

create table audit_log (
  id bigserial primary key,
  actor_user_id uuid references users(id),
  action text not null,
  target text,
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
