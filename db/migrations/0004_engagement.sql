-- Online engagement: how shoppers respond to a style before and after they buy.
--
-- One row per style, colour, region, hour and source. Counts only: no shopper
-- ids, IP addresses or anything else about a person. The region comes from
-- where the request came from ("CA-ON"), or the source's own region field.

create table engagement_buckets (
  brand_id     uuid not null references brands(id) on delete cascade,
  product_id   uuid not null references products(id) on delete cascade,
  color        text not null default '',
  region_code  text,                                      -- 'CA-ON', 'US'; null when unknown
  hour         timestamptz not null,                      -- start of the hour
  source       text not null check (source in ('pixel', 'ga4', 'import')),
  impressions  integer not null default 0 check (impressions >= 0),  -- seen in a collection list
  views        integer not null default 0 check (views >= 0),        -- product page views
  adds         integer not null default 0 check (adds >= 0),         -- units added to cart
  purchases    integer not null default 0 check (purchases >= 0)     -- units bought online
);
create unique index engagement_buckets_key
  on engagement_buckets(brand_id, product_id, color, coalesce(region_code, '*'), hour, source);
create index engagement_buckets_recent_idx on engagement_buckets(brand_id, hour);
