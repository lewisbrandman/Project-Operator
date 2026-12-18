-- Operator core schema.
-- Every business table carries brand_id: Operator is multi-brand from day one.

create table brands (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  is_demo     boolean not null default false,
  created_at  timestamptz not null default now()
);

-- People and sessions ------------------------------------------------------

create table users (
  id             uuid primary key default gen_random_uuid(),
  email          text not null unique check (email = lower(email)),
  name           text not null,
  password_hash  text not null,
  created_at     timestamptz not null default now()
);

create table memberships (
  user_id   uuid not null references users(id) on delete cascade,
  brand_id  uuid not null references brands(id) on delete cascade,
  role      text not null default 'member' check (role in ('owner', 'admin', 'member')),
  primary key (user_id, brand_id)
);

create table sessions (
  token_hash  text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  brand_id    uuid not null references brands(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_user_idx on sessions(user_id);

-- Shopify connection -------------------------------------------------------

create table shops (
  id                        uuid primary key default gen_random_uuid(),
  brand_id                  uuid not null references brands(id) on delete cascade,
  shop_domain               text not null unique,
  access_token_enc          text,
  access_token_expires_at   timestamptz,
  refresh_token_enc         text,
  refresh_token_expires_at  timestamptz,
  scopes                    text,
  installed_at              timestamptz not null default now(),
  uninstalled_at            timestamptz,
  last_synced_at            timestamptz
);
create index shops_brand_idx on shops(brand_id);

create table oauth_states (
  state        text primary key,
  brand_id     uuid not null references brands(id) on delete cascade,
  shop_domain  text not null,
  created_at   timestamptz not null default now()
);

create table bulk_operations (
  id            text primary key,           -- Shopify gid of the bulk operation
  brand_id      uuid not null references brands(id) on delete cascade,
  kind          text not null check (kind in ('products', 'inventory', 'orders')),
  status        text not null,
  url           text,
  error_code    text,
  object_count  bigint,
  created_at    timestamptz not null default now(),
  completed_at  timestamptz,
  ingested_at   timestamptz
);

-- Product and location hierarchy --------------------------------------------

create table locations (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id) on delete cascade,
  shopify_id    text,
  name          text not null,
  kind          text not null default 'store' check (kind in ('store', 'warehouse', 'online', 'other')),
  is_active     boolean not null default true,
  city          text,
  region        text,
  country       text,
  grade         text check (grade in ('A', 'B', 'C')),
  grade_locked  boolean not null default false,
  unique (brand_id, shopify_id)
);

create table products (
  id                  uuid primary key default gen_random_uuid(),
  brand_id            uuid not null references brands(id) on delete cascade,
  shopify_id          text,
  title               text not null,
  handle              text,
  product_type        text,
  vendor              text,
  status              text,
  tags                text[] not null default '{}',
  category            text,
  season              text,
  created_at_shopify  timestamptz,
  unique (brand_id, shopify_id)
);

create table variants (
  id                 uuid primary key default gen_random_uuid(),
  brand_id           uuid not null references brands(id) on delete cascade,
  product_id         uuid not null references products(id) on delete cascade,
  shopify_id         text,
  inventory_item_id  text,
  sku                text,
  title              text,
  color              text,
  size               text,
  price              numeric(12, 2),
  unit_cost          numeric(12, 2),
  unique (brand_id, shopify_id)
);
create index variants_product_idx on variants(product_id);
create index variants_inventory_item_idx on variants(brand_id, inventory_item_id);

-- Stock and sales ----------------------------------------------------------

create table inventory_levels (
  brand_id     uuid not null references brands(id) on delete cascade,
  variant_id   uuid not null references variants(id) on delete cascade,
  location_id  uuid not null references locations(id) on delete cascade,
  available    integer not null default 0,
  on_hand      integer not null default 0,
  committed    integer not null default 0,
  incoming     integer not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (variant_id, location_id)
);
create index inventory_levels_brand_idx on inventory_levels(brand_id, location_id);

-- Weekly end-of-week stock, used to tell low demand apart from being out of stock.
create table inventory_snapshots (
  brand_id     uuid not null references brands(id) on delete cascade,
  week_start   date not null,
  variant_id   uuid not null references variants(id) on delete cascade,
  location_id  uuid not null references locations(id) on delete cascade,
  on_hand      integer not null,
  primary key (week_start, variant_id, location_id)
);
create index inventory_snapshots_brand_idx on inventory_snapshots(brand_id, week_start);

create table orders (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id) on delete cascade,
  shopify_id    text,
  name          text,
  channel       text not null check (channel in ('online', 'pos', 'wholesale', 'other')),
  location_id   uuid references locations(id) on delete set null,
  created_at    timestamptz not null,
  cancelled_at  timestamptz,
  unique (brand_id, shopify_id)
);
create index orders_brand_created_idx on orders(brand_id, created_at);

create table order_lines (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id) on delete cascade,
  order_id      uuid not null references orders(id) on delete cascade,
  shopify_id    text,
  variant_id    uuid references variants(id) on delete set null,
  quantity      integer not null,
  net_quantity  integer not null,
  net_amount    numeric(12, 2) not null default 0,
  unique (brand_id, shopify_id)
);
create index order_lines_order_idx on order_lines(order_id);
create index order_lines_variant_idx on order_lines(brand_id, variant_id);

-- Wholesale units promised to accounts (NuORDER exports for now).
create table wholesale_commitments (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id) on delete cascade,
  variant_id    uuid not null references variants(id) on delete cascade,
  quantity      integer not null check (quantity >= 0),
  ship_start    date,
  ship_end      date,
  account_name  text,
  external_ref  text,
  created_at    timestamptz not null default now()
);
create index wholesale_commitments_brand_idx on wholesale_commitments(brand_id, variant_id);

-- Allocation ---------------------------------------------------------------

create table allocation_policies (
  brand_id    uuid primary key references brands(id) on delete cascade,
  settings    jsonb not null,
  updated_at  timestamptz not null default now()
);

create table allocation_runs (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid not null references brands(id) on delete cascade,
  kind        text not null check (kind in ('replenishment', 'first_allocation')),
  status      text not null default 'in_review'
                check (status in ('in_review', 'approved', 'sent', 'partially_sent', 'failed', 'discarded')),
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  approved_at timestamptz,
  params      jsonb not null default '{}',
  summary     jsonb not null default '{}'
);
create index allocation_runs_brand_idx on allocation_runs(brand_id, created_at desc);

create table allocation_lines (
  id                uuid primary key default gen_random_uuid(),
  run_id            uuid not null references allocation_runs(id) on delete cascade,
  brand_id          uuid not null references brands(id) on delete cascade,
  variant_id        uuid not null references variants(id) on delete cascade,
  from_location_id  uuid not null references locations(id),
  to_location_id    uuid not null references locations(id),
  proposed_qty      integer not null check (proposed_qty > 0),
  approved_qty      integer check (approved_qty >= 0),
  status            text not null default 'proposed' check (status in ('proposed', 'approved', 'rejected')),
  reason            text not null,
  flags             text[] not null default '{}',
  metrics           jsonb not null default '{}',
  edit_reason       text,
  updated_by        uuid references users(id) on delete set null,
  updated_at        timestamptz
);
create index allocation_lines_run_idx on allocation_lines(run_id);

-- Outbound actions, audit and jobs -------------------------------------------

-- Every write that leaves Operator goes through this table, once, by key.
create table actions (
  id               uuid primary key default gen_random_uuid(),
  brand_id         uuid not null references brands(id) on delete cascade,
  kind             text not null,
  idempotency_key  text not null unique,
  subject          text,
  payload          jsonb not null,
  status           text not null default 'pending' check (status in ('pending', 'running', 'succeeded', 'failed', 'skipped')),
  result           jsonb,
  error            text,
  attempts         integer not null default 0,
  created_by       uuid references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index actions_brand_status_idx on actions(brand_id, status);

create table audit_log (
  id        bigserial primary key,
  brand_id  uuid references brands(id) on delete cascade,
  actor     text not null,
  action    text not null,
  subject   text,
  details   jsonb not null default '{}',
  at        timestamptz not null default now()
);
create index audit_log_brand_idx on audit_log(brand_id, at desc);

create table jobs (
  id            bigserial primary key,
  brand_id      uuid references brands(id) on delete cascade,
  kind          text not null,
  payload       jsonb not null default '{}',
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  run_at        timestamptz not null default now(),
  attempts      integer not null default 0,
  max_attempts  integer not null default 5,
  last_error    text,
  locked_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index jobs_ready_idx on jobs(status, run_at);
