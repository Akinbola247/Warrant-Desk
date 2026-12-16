-- Ledger entries the upkeep keeps alive (contract instances and code) and
-- the ledger each was last seen live until; null when archived or missing.
create table ttl_watch (
  key text primary key,          -- base64 XDR LedgerKey
  kind text not null check (kind in ('instance', 'code')),
  label text not null,
  live_until int,
  checked_ledger int not null,
  checked_at timestamptz not null default now()
);
