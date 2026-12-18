-- A custodian who cannot open the signed order behind a warrant asks the
-- authority to share it. The request gives no access by itself: only the
-- authority's browser can seal the file's key to the custodians' passkeys.
create table order_requests (
  id uuid primary key default gen_random_uuid(),
  -- Warrant numbers start again in each registry contract.
  registry text not null,
  warrant_id bigint not null,
  custodian_org_id uuid not null references organizations(id) on delete cascade,
  requested_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- When the custodian could first open the order after asking.
  answered_at timestamptz
);
create index on order_requests (registry, warrant_id);
