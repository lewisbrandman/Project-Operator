-- Suppliers and purchase orders, and the finance settings that turn them into open-to-buy and cash.

create table suppliers (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references brands(id) on delete cascade,
  name            text not null,
  kind            text not null default 'factory' check (kind in ('factory', 'agent', 'mill', 'trims', 'other')),
  status          text not null default 'active' check (status in ('active', 'onboarding', 'paused')),
  country         text,
  city            text,
  contact_name    text,
  contact_email   text,
  lead_time_days  integer not null default 90,      -- order to warehouse, as agreed
  deposit_pct     numeric(5, 2) not null default 30, -- paid when the order is placed
  balance_days    integer not null default 30,      -- balance due this many days after it ships
  currency        text not null default 'USD',
  incoterm        text,
  moq_units       integer,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (brand_id, name)
);

alter table products add column supplier_id uuid references suppliers(id) on delete set null;
create index products_supplier_idx on products(supplier_id);

create table purchase_orders (
  id               uuid primary key default gen_random_uuid(),
  brand_id         uuid not null references brands(id) on delete cascade,
  supplier_id      uuid not null references suppliers(id) on delete restrict,
  number           text not null,
  status           text not null default 'placed'
                   check (status in ('draft', 'placed', 'in_production', 'shipped', 'received', 'cancelled')),
  season           text,
  placed_at        date,
  ex_factory_date  date,
  expected_at      date,          -- due in the warehouse
  shipped_at       date,
  received_at      date,
  notes            text,
  created_by       uuid references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (brand_id, number)
);
create index purchase_orders_supplier_idx on purchase_orders(supplier_id, status);

create table purchase_order_lines (
  id            uuid primary key default gen_random_uuid(),
  brand_id      uuid not null references brands(id) on delete cascade,
  po_id         uuid not null references purchase_orders(id) on delete cascade,
  variant_id    uuid not null references variants(id) on delete restrict,
  quantity      integer not null check (quantity > 0),
  received_qty  integer not null default 0,
  unit_cost     numeric(12, 2) not null,
  unique (po_id, variant_id)
);

create table finance_policies (
  brand_id    uuid primary key references brands(id) on delete cascade,
  settings    jsonb not null,
  updated_at  timestamptz not null default now()
);
