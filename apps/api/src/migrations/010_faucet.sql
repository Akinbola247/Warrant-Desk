-- One test-USDC drip per account per day. A row with no tx_hash is a send still in progress.
create table faucet_drips (
  id uuid primary key default gen_random_uuid(),
  account text not null,
  user_id uuid not null references users(id) on delete cascade,
  amount bigint not null,
  tx_hash text,
  created_at timestamptz not null default now()
);
create index on faucet_drips (account, created_at desc);
