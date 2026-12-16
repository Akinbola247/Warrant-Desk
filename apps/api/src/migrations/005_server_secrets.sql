-- Secrets the server makes for itself on first use and keeps across restarts,
-- such as the key behind the decoy passkeys given for unknown sign-in emails.
create table server_secrets (
  name text primary key,
  value bytea not null,
  created_at timestamptz not null default now()
);
