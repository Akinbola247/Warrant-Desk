-- Officers who may sign for an organization's account besides the officer
-- who created it.
--
-- A passkey's sealing key (X25519, from the passkey's own PRF secret) lets
-- the account's creator seal the account's confidential spending key to it.
alter table passkeys add column sealing_key text;  -- base64, 32 bytes

-- The officer's passkey signs under context rules on the account scoped to
-- the contracts they may call (`rules`: contract -> rule id), checked on-chain
-- when recorded. `sealed_key` is the account's spending key sealed to the
-- passkey, for accounts that hold a confidential balance.
create table account_signers (
  account text not null references accounts(address) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  credential_id text not null references passkeys(credential_id) on delete cascade,
  rules jsonb not null,
  sealed_key jsonb,
  granted_by uuid references users(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (account, user_id)
);
