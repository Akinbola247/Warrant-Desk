-- Notices that are not tied to one chain event (identity, business review)
-- still need to be sent once.
alter table notifications add column dedupe text;
create unique index notifications_dedupe on notifications (user_id, kind, dedupe) where dedupe is not null;
