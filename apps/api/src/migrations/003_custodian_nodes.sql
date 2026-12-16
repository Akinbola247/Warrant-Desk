-- Custodian organizations register their node: the on-chain node address and
-- the URL authorities and peers reach it at.
alter table organizations
  add column node_address text,
  add column node_url text;
create unique index on organizations(node_address) where node_address is not null;
