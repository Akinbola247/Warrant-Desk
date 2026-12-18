-- The upkeep also keeps single stored values alive, such as the council key
-- the token reads on every payment.
alter table ttl_watch drop constraint ttl_watch_kind_check;
alter table ttl_watch add constraint ttl_watch_kind_check check (kind in ('instance', 'code', 'data'));
