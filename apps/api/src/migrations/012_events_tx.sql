-- A page that changed something waits for its own transaction to be archived.
create index on events(tx_hash);
