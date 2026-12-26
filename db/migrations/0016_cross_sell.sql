-- Cross-sell strength: how much more often customers who started with a
-- family bought next_family second than all second-order customers did.
alter table second_order_picks add column if not exists lift numeric;
