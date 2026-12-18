-- An authority asks Warrant Desk to block the account named in one of its
-- warrants. Only the operator's compliance desk can block, on-chain and with
-- a public reason; the request itself gives nothing.
create table block_requests (
  id uuid primary key default gen_random_uuid(),
  -- Warrant numbers start again in each registry contract.
  registry text not null,
  warrant_id bigint not null,
  account text not null,
  authority_org_id uuid not null references organizations(id) on delete cascade,
  requested_by uuid references users(id) on delete set null,
  -- Proposed for the public record.
  reason text not null,
  -- For the operator only.
  note text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references users(id) on delete set null,
  outcome text check (outcome in ('blocked', 'declined', 'withdrawn')),
  -- The operator's answer when declining.
  answer text,
  tx text,
  check ((decided_at is null) = (outcome is null))
);
create unique index block_requests_one_open on block_requests (registry, warrant_id) where decided_at is null;
create index on block_requests (account);
