-- Documents, encrypted in the browser that added them. The server holds
-- ciphertext, the file's fingerprint (SHA-256 of the file itself) and the
-- file's key sealed to each passkey that may open it. It holds nothing that
-- opens a file or shows its name.
--
--   order      the signed order behind a warrant, for the custodians
--   business   a business's registration papers, for Warrant Desk staff
--   authority  an authority's papers, for staff and then the custodians
create table documents (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('order', 'business', 'authority')),
  -- Whose document it is, whoever added it.
  org_id uuid not null references organizations(id) on delete cascade,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  size int not null check (size > 0),          -- of the file itself
  info bytea not null,                         -- the file's name and type, encrypted
  content bytea not null,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, kind, fingerprint)
);
-- Already encrypted, so compressing it would only cost time.
alter table documents alter column content set storage external;

-- The file's key, sealed to one passkey. Goes away with the passkey.
create table document_keys (
  document_id uuid not null references documents(id) on delete cascade,
  credential_id text not null references passkeys(credential_id) on delete cascade,
  sealed jsonb not null,
  shared_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (document_id, credential_id)
);
create index on document_keys(credential_id);

-- Who fetched a document to open it, the first time.
create table document_opens (
  document_id uuid not null references documents(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  at timestamptz not null default now(),
  primary key (document_id, user_id)
);

-- What an authority's proposal names on Stellar: the exact text whose SHA-256
-- is the `dossier_hash`, listing the fingerprint of every paper put forward.
create table dossiers (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  org_id uuid not null references organizations(id) on delete cascade,
  manifest text not null,
  created_at timestamptz not null default now()
);
create index on dossiers(org_id);
