-- The follow-up email: who it comes from and what it says, one row per brand.
-- No customer names or addresses: the brand's email tool fills in the name.
create table if not exists follow_up_settings (
  brand_id   uuid primary key references brands(id) on delete cascade,
  settings   jsonb not null default '{}',
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
