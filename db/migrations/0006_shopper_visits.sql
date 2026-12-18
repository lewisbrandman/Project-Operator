-- Anonymous shoppers on the site, from the Operator pixel, for shoppers who
-- allow analytics. A shopper is a salted hash of Shopify's browser id: no
-- customer, IP address or raw id is kept, and visits are deleted after 30 days.

alter table brands add column visitor_salt text not null default replace(gen_random_uuid()::text, '-', '');

create table shopper_visits (
  id                uuid primary key default gen_random_uuid(),
  brand_id          uuid not null references brands(id) on delete cascade,
  shopper           text not null,                 -- hash of the browser id with the brand's salt
  arm               text not null check (arm in ('ruled', 'holdout')),  -- holdout: shown the region's order, unpersonalised
  region_code       text,
  started_at        timestamptz not null,
  last_at           timestamptz not null,
  landing           text,                          -- 'home', 'collection:<handle>', 'product', 'search', 'other'
  source            text,                          -- 'search', 'social', 'email', 'direct', 'other'
  return_visit      boolean not null default false, -- the same browser visited in the last 30 days
  first_product_id  uuid references products(id) on delete set null,
  first_color       text,
  views             integer not null default 0,
  adds              integer not null default 0,
  purchased         boolean not null default false,
  revenue           numeric(12, 2) not null default 0
);
create index shopper_visits_brand_idx on shopper_visits(brand_id, started_at);
create index shopper_visits_shopper_idx on shopper_visits(brand_id, shopper, last_at);

-- What happened in each visit, style by style.
create table visit_events (
  visit_id    uuid not null references shopper_visits(id) on delete cascade,
  brand_id    uuid not null references brands(id) on delete cascade,
  at          timestamptz not null,
  kind        text not null check (kind in ('view', 'add', 'purchase')),
  product_id  uuid not null references products(id) on delete cascade,
  color       text not null default '',
  qty         integer not null default 1
);
create index visit_events_visit_idx on visit_events(visit_id);
create index visit_events_brand_idx on visit_events(brand_id, kind, at);
