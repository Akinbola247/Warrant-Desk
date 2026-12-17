-- Which contracts a saved position covers. A position left by an earlier
-- deployment says nothing about the current one's first events.
alter table sync_state add column contracts text;
