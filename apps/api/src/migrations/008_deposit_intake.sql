-- Classic G deposit addresses bound 1:1 to each smart account (C).
-- The server holds the G secret (encrypted) and forwards public USDC onto the C.
alter table accounts
  add column if not exists deposit_g text unique,
  add column if not exists deposit_g_secret bytea,
  add column if not exists deposit_g_at timestamptz;

create table if not exists deposit_events (
  id bigserial primary key,
  account text not null references accounts(address),
  deposit_g text not null,
  amount numeric not null,
  forward_tx text,
  status text not null default 'detected'
    check (status in ('detected', 'forwarded', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  forwarded_at timestamptz
);

create index if not exists deposit_events_account on deposit_events (account, created_at desc);
create index if not exists deposit_events_pending on deposit_events (status) where status in ('detected', 'failed');
