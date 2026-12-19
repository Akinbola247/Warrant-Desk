-- Calls from an organization's account that need more than one person.
--
-- With a team whose payments need two approvals, the first officer signs the
-- call and it waits here; each further officer adds their signature to the
-- same authorization entries, and once the account's team is satisfied the
-- API sends the calls, in order, through the relayer. `items` holds each
-- call with its entries (base64 XDR), signatures merged as they arrive.
-- `after` is what the API records once the calls have landed, such as a
-- change of signing access. Only one request that moves money can wait per
-- account: a confidential payment is proved against the balance as it is.
create table approvals (
  id uuid primary key default gen_random_uuid(),
  account text not null references accounts(address) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('pay', 'withdraw', 'bank', 'payroll', 'team')),
  title text not null,
  money boolean not null,
  items jsonb not null,
  after jsonb,
  valid_until bigint not null,
  status text not null default 'waiting' check (status in ('waiting', 'sending', 'sent', 'failed', 'cancelled', 'expired')),
  sent jsonb not null default '[]',
  error text,
  closed_by uuid references users(id) on delete set null,
  closed_at timestamptz
);
create index on approvals (org_id, created_at desc);
create unique index approvals_one_payment on approvals (account) where money and status in ('waiting', 'sending');
