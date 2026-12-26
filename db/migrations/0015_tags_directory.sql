-- A brand's tags (who it dresses, what it makes) decide which shared
-- directory entries it sees: suppliers, capital sources, and later practices.
alter table brands add column if not exists tags text[] not null default '{}';
-- Where its products live, so links in notes and pages open the real page.
alter table brands add column if not exists site_url text;
update brands set site_url = 'https://www.psychobunny.com' where is_demo and name like 'Psycho Bunny%' and site_url is null;
update brands set tags = '{men,apparel,knitwear,swimwear}' where is_demo and name like 'Psycho Bunny%' and tags = '{}';

-- Shared across every brand: public facts only. A brand's own quotes, costs,
-- orders and savings stay in its own tables (suppliers, purchase_orders).
create table if not exists directory_suppliers (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique,
  name            text not null,
  country         text,
  city            text,
  website         text,
  kind            text not null default 'factory',
  for_tags        text[] not null default '{}',
  makes_tags      text[] not null default '{}',
  specialties     text,
  certifications  text[] not null default '{}',
  min_order       text,
  contact         text,
  source          text,
  verified        boolean not null default false,
  checked_on      date,
  updated_at      timestamptz not null default now()
);

create table if not exists capital_sources (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  kind        text not null,
  website     text,
  regions     text[] not null default '{}',
  for_tags    text[] not null default '{}',
  makes_tags  text[] not null default '{}',
  size        text,
  terms       text,
  contact     text,
  source      text,
  verified    boolean not null default false,
  checked_on  date,
  updated_at  timestamptz not null default now()
);

alter table suppliers add column if not exists directory_id uuid references directory_suppliers(id) on delete set null;
alter table suppliers add column if not exists website text;
