-- Passkey smart accounts and the fee-sponsoring relayer.

alter table accounts
  add column key_data bytea,                    -- 65-byte P-256 key || credential id, as the account stores it
  add column salt bytea,                        -- factory salt: zeros for a person, sha256(org id) for an organization
  add column credential_id text references passkeys(credential_id) on delete set null,
  add column status text not null default 'deployed' check (status in ('pending', 'deployed', 'failed')),
  add column deploy_tx text,
  add column deployed_at timestamptz,
  add column last_error text;
create index on accounts(status) where status = 'pending';

-- Every transaction the relayer paid for.
create table relayed_transactions (
  id bigserial primary key,
  user_id uuid references users(id) on delete set null,   -- null for the operator's own (account deployment)
  channel text not null,
  contract text not null,
  fn text not null,
  tx_hash text,
  status text not null check (status in ('submitted', 'success', 'failed', 'rejected')),
  fee_charged bigint,
  error text,
  created_at timestamptz not null default now()
);
create index on relayed_transactions(user_id, created_at);
