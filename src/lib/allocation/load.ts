import { query, queryOne, type Queryable } from "../db";
import { gradeStores } from "./grading";
import type { SizeSalesRow } from "./sizeCurves";
import {
  DEFAULT_POLICY,
  type AllocationPolicy,
  type Grade,
  type StorePosition,
  type StoreRef,
  type VariantRef,
  type WarehouseSupply,
  type WeeklySales,
  type WeeklyStock,
} from "./types";

/** Loads a brand's allocation inputs from Postgres. Weeks run Monday to Sunday; week 0 is the last full week. */

function deepMerge<T>(base: T, override: unknown): T {
  if (!override || typeof override !== "object" || Array.isArray(override)) return (override ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
    const current = out[k];
    out[k] = current && typeof current === "object" && !Array.isArray(current) ? deepMerge(current, v) : v;
  }
  return out as T;
}

export async function loadPolicy(brandId: string, db?: Queryable): Promise<AllocationPolicy> {
  const row = await queryOne<{ settings: unknown }>(`select settings from allocation_policies where brand_id = $1`, [brandId], db);
  return deepMerge(DEFAULT_POLICY, row?.settings ?? {});
}

export async function savePolicy(brandId: string, policy: AllocationPolicy, db?: Queryable) {
  await query(
    `insert into allocation_policies (brand_id, settings) values ($1, $2)
     on conflict (brand_id) do update set settings = excluded.settings, updated_at = now()`,
    [brandId, JSON.stringify(policy)],
    db,
  );
}

/** Re-grades stores on recent net sales and saves grades a person hasn't locked. */
export async function refreshGrades(brandId: string, policy: AllocationPolicy, db?: Queryable): Promise<Map<string, Grade>> {
  const rows = await query<{ id: string; grade: Grade | null; grade_locked: boolean; net_sales: string }>(
    `select l.id, l.grade, l.grade_locked, coalesce(sum(ol.net_amount), 0)::text as net_sales
       from locations l
       left join orders o on o.location_id = l.id and o.cancelled_at is null
            and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int)
       left join order_lines ol on ol.order_id = o.id
      where l.brand_id = $1 and l.kind = 'store' and l.is_active
      group by l.id`,
    [brandId, policy.grading.lookbackWeeks],
    db,
  );
  const locked = new Map(rows.filter((r) => r.grade_locked && r.grade).map((r) => [r.id, r.grade!] as const));
  const grades = gradeStores(
    rows.map((r) => ({ locationId: r.id, netSales: Number(r.net_sales) })),
    policy,
    locked,
  );
  for (const [id, grade] of grades) {
    if (!locked.has(id)) await query(`update locations set grade = $2 where id = $1`, [id, grade], db);
  }
  return grades;
}

export async function loadStores(brandId: string, db?: Queryable): Promise<StoreRef[]> {
  const rows = await query<{ id: string; name: string; grade: Grade | null }>(
    `select id, name, grade from locations where brand_id = $1 and kind = 'store' and is_active order by name`,
    [brandId],
    db,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, grade: r.grade ?? "C" }));
}

export async function loadVariants(brandId: string, db?: Queryable): Promise<VariantRef[]> {
  const rows = await query<{ id: string; product_id: string; title: string; color: string | null; category: string | null; size: string | null }>(
    `select v.id, v.product_id, p.title, v.color, coalesce(p.category, p.product_type) as category, v.size
       from variants v join products p on p.id = v.product_id
      where v.brand_id = $1 and coalesce(p.status, 'ACTIVE') <> 'ARCHIVED'`,
    [brandId],
    db,
  );
  return rows.map((r) => ({
    id: r.id,
    optionKey: `${r.product_id}:${r.color ?? ""}`,
    optionLabel: r.color ? `${r.title} / ${r.color}` : r.title,
    category: r.category ?? "Uncategorised",
    size: r.size ?? "One size",
  }));
}

export async function loadStoreSales(brandId: string, weeks: number, db?: Queryable): Promise<WeeklySales[]> {
  const rows = await query<{ location_id: string; variant_id: string; week_index: number; units: number }>(
    `select o.location_id, ol.variant_id,
            ((date_trunc('week', now())::date - date_trunc('week', o.created_at)::date) / 7 - 1)::int as week_index,
            sum(ol.net_quantity)::int as units
       from orders o
       join order_lines ol on ol.order_id = o.id
       join locations l on l.id = o.location_id and l.kind = 'store'
      where o.brand_id = $1 and o.cancelled_at is null and ol.variant_id is not null
        and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int)
        and o.created_at < date_trunc('week', now())
      group by 1, 2, 3`,
    [brandId, weeks],
    db,
  );
  return rows.map((r) => ({ locationId: r.location_id, variantId: r.variant_id, weekIndex: r.week_index, units: r.units }));
}

export async function loadSnapshots(brandId: string, weeks: number, db?: Queryable): Promise<{ stock: WeeklyStock[]; haveSnapshots: boolean }> {
  const rows = await query<{ location_id: string; variant_id: string; week_index: number; on_hand: number }>(
    `select s.location_id, s.variant_id,
            ((date_trunc('week', now())::date - s.week_start) / 7 - 1)::int as week_index, s.on_hand
       from inventory_snapshots s
       join locations l on l.id = s.location_id and l.kind = 'store'
      where s.brand_id = $1
        and s.week_start >= (date_trunc('week', now()) - make_interval(weeks => $2::int + 1))::date
        and s.week_start < date_trunc('week', now())::date`,
    [brandId, weeks],
    db,
  );
  // Snapshots only explain stockouts once they cover most of the demand window.
  const weeksCovered = new Set(rows.map((r) => r.week_index)).size;
  return {
    stock: rows.map((r) => ({ locationId: r.location_id, variantId: r.variant_id, weekIndex: r.week_index, onHand: r.on_hand })),
    haveSnapshots: weeksCovered >= Math.ceil(weeks / 2),
  };
}

export async function loadStorePositions(brandId: string, db?: Queryable): Promise<StorePosition[]> {
  const rows = await query<{ location_id: string; variant_id: string; available: number; incoming: number }>(
    `select il.location_id, il.variant_id, il.available, il.incoming
       from inventory_levels il join locations l on l.id = il.location_id
      where il.brand_id = $1 and l.kind = 'store' and l.is_active`,
    [brandId],
    db,
  );
  return rows.map((r) => ({ locationId: r.location_id, variantId: r.variant_id, onHand: r.available, inTransit: r.incoming }));
}

export async function loadWarehouseSupply(brandId: string, db?: Queryable): Promise<WarehouseSupply[]> {
  const rows = await query<{ location_id: string; variant_id: string; available: number }>(
    `select il.location_id, il.variant_id, il.available
       from inventory_levels il join locations l on l.id = il.location_id
      where il.brand_id = $1 and l.kind = 'warehouse' and l.is_active and il.available > 0`,
    [brandId],
    db,
  );
  return rows.map((r) => ({ locationId: r.location_id, variantId: r.variant_id, available: r.available }));
}

/** Units the warehouse keeps back: open wholesale commitments plus weeks of online sales. */
export async function loadReserved(brandId: string, policy: AllocationPolicy, db?: Queryable): Promise<Map<string, number>> {
  const reserved = new Map<string, number>();
  if (policy.supply.holdWholesaleCommitments) {
    const rows = await query<{ variant_id: string; units: number }>(
      `select variant_id, sum(quantity)::int as units from wholesale_commitments
        where brand_id = $1 and (ship_end is null or ship_end >= current_date) group by variant_id`,
      [brandId],
      db,
    );
    for (const r of rows) reserved.set(r.variant_id, (reserved.get(r.variant_id) ?? 0) + r.units);
  }
  if (policy.supply.webReserveWeeks > 0) {
    const rows = await query<{ variant_id: string; weekly: string }>(
      `select ol.variant_id, (sum(ol.net_quantity)::numeric / $2::int)::text as weekly
         from orders o join order_lines ol on ol.order_id = o.id
        where o.brand_id = $1 and o.channel = 'online' and o.cancelled_at is null and ol.variant_id is not null
          and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int)
        group by ol.variant_id`,
      [brandId, policy.demand.lookbackWeeks],
      db,
    );
    for (const r of rows) {
      const units = Math.ceil(Number(r.weekly) * policy.supply.webReserveWeeks);
      if (units > 0) reserved.set(r.variant_id, (reserved.get(r.variant_id) ?? 0) + units);
    }
  }
  return reserved;
}

export async function loadSizeCurveRows(brandId: string, weeks: number, db?: Queryable): Promise<SizeSalesRow[]> {
  const rows = await query<{ category: string; grade: Grade | null; size: string; units: number }>(
    `select coalesce(p.category, p.product_type, 'Uncategorised') as category, l.grade, coalesce(v.size, 'One size') as size,
            sum(ol.net_quantity)::int as units
       from orders o
       join order_lines ol on ol.order_id = o.id
       join variants v on v.id = ol.variant_id
       join products p on p.id = v.product_id
       join locations l on l.id = o.location_id and l.kind = 'store'
      where o.brand_id = $1 and o.cancelled_at is null
        and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int)
      group by 1, 2, 3`,
    [brandId, weeks],
    db,
  );
  return rows.map((r) => ({ category: r.category, grade: r.grade ?? "*", size: r.size, units: r.units }));
}
