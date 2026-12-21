-- The developer platform: other products offer private USDC payments through
-- Warrant Desk with keys, without running any of it themselves.
--
-- An app is one product. Its people sign with passkeys made on the product's
-- own site; their accounts are ordinary Warrant Desk passkey accounts, under
-- the same token, policy, deny list and warrant rules as everyone else's.
-- The product never holds their keys.

create table dev_apps (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid references users(id) on delete set null,
  -- Web origins whose pages may use the app's publishable key.
  allowed_origins text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'suspended', 'closed')),
  -- Why Warrant Desk staff suspended it, shown to the app's team.
  status_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table dev_app_members (
  app_id uuid not null references dev_apps(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'viewer')),
  added_by uuid references users(id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (app_id, user_id)
);
create index on dev_app_members(user_id);

-- Publishable keys are public by design (they sit in web pages) and are kept
-- as they are. Secret keys are shown once and kept only as a hash.
create table dev_api_keys (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references dev_apps(id) on delete cascade,
  kind text not null check (kind in ('publishable', 'secret')),
  token text unique,
  token_hash bytea unique,
  -- The key's prefix and last four characters, to tell keys apart.
  hint text not null,
  label text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  check ((kind = 'publishable' and token is not null and token_hash is null)
      or (kind = 'secret' and token is null and token_hash is not null))
);
create index on dev_api_keys(app_id);

-- Passkey accounts made through an app. The address follows from the passkey
-- and the app, so the product knows it before the account exists on-chain.
create table dev_app_accounts (
  address text primary key,
  app_id uuid not null references dev_apps(id) on delete restrict,
  key_data bytea not null,
  salt bytea not null,
  credential_id text not null,
  -- The product's own id for the person, set from its server.
  reference text,
  status text not null default 'pending' check (status in ('pending', 'deployed', 'failed')),
  deploy_tx text,
  deployed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index on dev_app_accounts(app_id, created_at desc);
create index on dev_app_accounts(app_id, credential_id);
create index on dev_app_accounts(status) where status = 'pending';

-- What happened to an app's accounts, from the chain and from the API.
create table dev_events (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references dev_apps(id) on delete cascade,
  type text not null,
  account text,
  data jsonb not null,
  -- The archived chain event it came from, or what the API did.
  source text not null,
  created_at timestamptz not null default now(),
  unique (app_id, source, type, account)
);
create index on dev_events(app_id, created_at desc);
create index on dev_events(app_id, account, created_at desc);

-- How far the archive has been read for apps' events.
create table dev_event_cursor (
  id boolean primary key default true check (id),
  last_event text not null
);

create table dev_webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references dev_apps(id) on delete cascade,
  url text not null,
  description text,
  -- Event types to send; empty sends every type.
  events text[] not null default '{}',
  -- Signing secret (whsec_…): the app's server checks each delivery with it.
  secret text not null,
  enabled boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on dev_webhook_endpoints(app_id);

create table dev_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references dev_webhook_endpoints(id) on delete cascade,
  event_id uuid not null references dev_events(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  response_status int,
  response_body text,
  error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (endpoint_id, event_id)
);
create index on dev_webhook_deliveries(next_attempt_at) where status = 'pending';
create index on dev_webhook_deliveries(endpoint_id, created_at desc);

-- Network fees paid for each app, for its usage page.
alter table relayed_transactions add column app_id uuid references dev_apps(id) on delete set null;
create index on relayed_transactions(app_id, created_at) where app_id is not null;

-- Test USDC for an app's accounts, on testnet.
alter table faucet_drips alter column user_id drop not null;
alter table faucet_drips add column app_id uuid references dev_apps(id) on delete cascade;
alter table faucet_drips add constraint faucet_drips_owner check (user_id is not null or app_id is not null);
