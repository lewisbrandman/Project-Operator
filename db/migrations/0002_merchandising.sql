-- Merchandising: what the site shows first, region by region.

alter table products add column image_url text;
alter table orders add column region_code text;            -- 'CA-ON', 'US-NY'; from the store, or the shipping province when allowed
create index orders_brand_region_idx on orders(brand_id, region_code, created_at);

-- A region groups one or more country-province codes ("CA-ON") or whole countries ("US").
create table regions (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid not null references brands(id) on delete cascade,
  code        text not null,
  name        text not null,
  matches     text[] not null,
  created_at  timestamptz not null default now(),
  unique (brand_id, code)
);

-- A merchandiser's call on one style and colour, everywhere or in one region.
create table merch_overrides (
  id           uuid primary key default gen_random_uuid(),
  brand_id     uuid not null references brands(id) on delete cascade,
  product_id   uuid not null references products(id) on delete cascade,
  color        text not null default '',
  region_code  text,                                    -- null = every region
  action       text not null check (action in ('pin', 'push', 'bury', 'hide')),
  note         text,
  ends_at      timestamptz,
  created_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create unique index merch_overrides_one_per_scope on merch_overrides(brand_id, product_id, color, coalesce(region_code, '*'));

create table merch_policies (
  brand_id    uuid primary key references brands(id) on delete cascade,
  settings    jsonb not null,
  updated_at  timestamptz not null default now()
);
