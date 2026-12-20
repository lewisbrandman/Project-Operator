-- A demo brand's made-up history is written as of one moment. Each day the
-- whole history moves forward by whole days so the demo stays current:
-- demo_as_of is the moment the data now reads as of.
alter table brands add column if not exists demo_as_of timestamptz;
alter table brands add column if not exists demo_days_moved integer not null default 0;
update brands set demo_as_of = coalesce((select max(created_at) from orders o where o.brand_id = brands.id), now())
 where is_demo and demo_as_of is null;
