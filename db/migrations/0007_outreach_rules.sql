-- Outreach rules from the research: Second order and Protect full price.

-- Each customer's share of units bought at full price, and what their first order held.
alter table customer_values
  add column full_price_share numeric,       -- units at 95% of price or more, over all units
  add column first_full_price boolean,       -- every unit of the first order at full price
  add column first_family     text,          -- the style family with the most units in the first order
  add column first_size       text;          -- the size with the most units in the first order

-- What customers bought second, by the style family they started with ('*' for everyone).
create table second_order_picks (
  brand_id     uuid not null references brands(id) on delete cascade,
  family       text not null,
  rank         integer not null,
  next_family  text not null,
  customers    integer not null,   -- customers who started with family and bought next_family in their second order
  share        numeric not null,   -- of the customers who started with family and placed a second order
  primary key (brand_id, family, rank)
);
