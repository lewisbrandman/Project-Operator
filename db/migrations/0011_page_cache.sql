-- Slow summaries (a year of customers, a season's forecast) are worked out
-- once and kept here, so a page opens at once on any server. A page shows the
-- kept copy and works out a fresh one after answering when it is old.
create table if not exists page_cache (
  brand_id    uuid not null references brands(id) on delete cascade,
  key         text not null,
  version     text not null,
  data        text not null,
  computed_at timestamptz not null default now(),
  primary key (brand_id, key)
);
