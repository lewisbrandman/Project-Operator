-- Best, base and worst case: one set of assumptions per brand, shared by every tab.
-- A driver with no row follows what its tab measures; a row pins the three values someone chose.
create table scenario_assumptions (
  brand_id    uuid not null references brands(id) on delete cascade,
  driver      text not null,          -- e.g. 'growth_pos', 'instock', 'days_late'
  worst       numeric not null,
  base        numeric not null,
  best        numeric not null,
  updated_by  uuid references users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (brand_id, driver)
);
