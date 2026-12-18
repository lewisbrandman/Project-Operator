-- Customers, for lifetime value. Only Shopify's customer id is kept: no
-- names, emails, phone numbers or addresses (protected customer data, level 1).

alter table orders add column customer_ref text;          -- 'gid://shopify/Customer/123'; null for guests and wholesale
create index orders_brand_customer_idx on orders(brand_id, customer_ref, created_at) where customer_ref is not null;

-- The fitted models for a brand, refreshed nightly.
create table ltv_models (
  brand_id      uuid primary key references brands(id) on delete cascade,
  fitted_at     timestamptz not null default now(),
  as_of         timestamptz not null,               -- the calibration end: orders up to here
  customers     integer not null,
  bgnbd         jsonb not null,                     -- { r, alpha, a, b }, weeks
  gamma_gamma   jsonb,                              -- { p, q, gamma }; null with too few repeat buyers
  notes         jsonb not null default '{}'
);

-- One row per customer: what they have done and what they are expected to do.
create table customer_values (
  brand_id             uuid not null references brands(id) on delete cascade,
  customer_ref         text not null,
  first_order_at       timestamptz not null,
  last_order_at        timestamptz not null,
  orders               integer not null,             -- order days, counting the first
  spend                numeric(12, 2) not null,      -- net of discounts and refunds, all orders
  second_order_at      timestamptz,
  spend_90d            numeric(12, 2),               -- net in the first 90 days; null until 90 days have passed
  first_channel        text,
  first_region         text,
  channels             text[] not null default '{}', -- every channel they have bought in
  p_alive              numeric(6, 4) not null,
  expected_orders_52w  numeric(8, 3) not null,
  expected_spend_order numeric(12, 2) not null,
  value_52w            numeric(12, 2) not null,      -- predicted net sales in the next 52 weeks
  segment              text not null,
  primary key (brand_id, customer_ref)
);
create index customer_values_segment_idx on customer_values(brand_id, segment);

-- Customers whose data the shop asked us to erase (customers/redact). Only a
-- hash is kept, so a later sync of an old order cannot bring the id back.
create table customer_redactions (
  brand_id     uuid not null references brands(id) on delete cascade,
  ref_hash     text not null,                     -- sha256 of the customer gid, hex
  redacted_at  timestamptz not null default now(),
  primary key (brand_id, ref_hash)
);

-- First purchases that bring customers back, by style family (styles that
-- share a title, so colours count together), refreshed with the model.
create table style_retention (
  brand_id          uuid not null references brands(id) on delete cascade,
  family            text not null,                 -- lower-case title
  title             text not null,
  product_ids       uuid[] not null,
  first_buyers      integer not null,              -- first orders at least window_days old that held the family
  returned          integer not null,              -- of them, ordered again within window_days
  expected          numeric(10, 2) not null,       -- returns expected from their channel, discount and month
  lift_raw          numeric(8, 3),
  lift              numeric(8, 3) not null,        -- shrunk toward 1 on small samples
  vs_brand          numeric(8, 3) not null,        -- return rate against the brand's, uncontrolled, also shrunk
  discounted_share  numeric(6, 4) not null,        -- first orders bought at a discount
  store_share       numeric(6, 4) not null,        -- first orders bought in a store
  value_52w         numeric(12, 2),                -- these customers' mean predicted value
  units_first_full  integer not null default 0,    -- units on customers' first orders, full price
  units_first_deep  integer not null default 0,    -- units on first orders at 30% off or more
  units_returning   integer not null default 0,    -- units on later orders
  window_days       integer not null,
  primary key (brand_id, family)
);
