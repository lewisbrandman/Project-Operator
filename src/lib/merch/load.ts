import { query, queryOne, type Queryable } from "../db";
import { FRONT_DOOR } from "../marketing/customers";
import { type FrontDoors, rankRegion } from "./rank";
import { regionFor, regionName, regionsToAdd } from "./regions";
import { DEFAULT_MERCH_POLICY, type EngagementBucket, type MerchItem, type MerchOverride, type MerchPolicy, type Region, type SaleBucket } from "./types";

/** "CA-ON" for a location or an order's region columns. */
const LOCATION_REGION = `case when l.country is null then null when l.region is null or l.region = '' then upper(l.country)
                         else upper(l.country) || '-' || upper(regexp_replace(l.region, '^[A-Za-z]{2}-', '')) end`;

/**
 * Makes sure the brand has its regions: every province or state with a
 * store, then the places that sold most in the last year, then the biggest
 * markets with no sales yet, up to 23 (24 choices with Everywhere). Existing
 * regions, and any names people gave them, are kept.
 */
export async function ensureRegions(brandId: string, db?: Queryable) {
  const [existing, stores, sales] = await Promise.all([
    loadRegions(brandId, db),
    query<{ code: string | null }>(
      `select distinct ${LOCATION_REGION} as code
         from locations l
        where l.brand_id = $1 and l.kind = 'store' and l.is_active and l.country is not null`,
      [brandId],
      db,
    ),
    query<{ code: string }>(
      `select o.region_code as code
         from orders o join order_lines ol on ol.order_id = o.id
        where o.brand_id = $1 and o.region_code is not null and o.channel in ('online', 'pos')
          and o.created_at > now() - interval '365 days'
        group by o.region_code
       having sum(ol.net_quantity) > 0
        order by sum(ol.net_quantity) desc`,
      [brandId],
      db,
    ),
  ]);
  const add = regionsToAdd({
    existing,
    storeCodes: stores.map((s) => s.code).filter((c): c is string => !!c),
    bySales: sales.map((s) => s.code),
  });
  if (add.length === 0) return existing;
  const rows = add.map((code) => ({ code, name: regionName(code), matches: [code] }));
  if (rows.length) {
    await query(
      `insert into regions (brand_id, code, name, matches)
       select $1, r.code, r.name, array(select jsonb_array_elements_text(r.matches))
         from jsonb_to_recordset($2::jsonb) as r(code text, name text, matches jsonb)
       on conflict (brand_id, code) do nothing`,
      [brandId, JSON.stringify(rows)],
      db,
    );
  }
  return loadRegions(brandId, db);
}

export async function loadRegions(brandId: string, db?: Queryable): Promise<Region[]> {
  return query<Region>(`select code, name, matches from regions where brand_id = $1 order by name`, [brandId], db);
}

export async function loadMerchPolicy(brandId: string, db?: Queryable): Promise<MerchPolicy> {
  const rows = await query<{ settings: Partial<MerchPolicy> }>(`select settings from merch_policies where brand_id = $1`, [brandId], db);
  const settings = rows[0]?.settings ?? {};
  return { ...DEFAULT_MERCH_POLICY, ...settings, rules: { ...DEFAULT_MERCH_POLICY.rules, ...(settings.rules ?? {}) } };
}

export async function saveMerchPolicy(brandId: string, policy: MerchPolicy, db?: Queryable) {
  await query(
    `insert into merch_policies (brand_id, settings) values ($1, $2::jsonb)
     on conflict (brand_id) do update set settings = excluded.settings, updated_at = now()`,
    [brandId, JSON.stringify(policy)],
    db,
  );
}

export async function loadCategories(brandId: string, db?: Queryable) {
  const rows = await query<{ category: string }>(
    `select distinct category from products where brand_id = $1 and category is not null and coalesce(status, 'ACTIVE') = 'ACTIVE' order by 1`,
    [brandId],
    db,
  );
  return rows.map((r) => r.category);
}

/**
 * One item per style and colour. Online stock is what the warehouse and online
 * locations hold, since those fill web orders; total stock counts every
 * location, for weeks of cover.
 */
export async function loadMerchItems(brandId: string, options: { category?: string | null } = {}, db?: Queryable): Promise<MerchItem[]> {
  const rows = await query<{
    product_id: string;
    color: string;
    title: string;
    handle: string | null;
    category: string | null;
    image_url: string | null;
    price: string | null;
    variant_gid: string | null;
    launched_at: Date | null;
    tagged_new: boolean;
    sizes_total: number;
    sizes_online: number;
    sizes_out: string[];
    units_online: number;
    units_total: number;
    units_28d: number;
  }>(
    `with stock as (
       select il.variant_id,
              sum(greatest(il.available, 0)) filter (where l.kind in ('warehouse', 'online'))::int as online,
              sum(greatest(il.available, 0))::int as total
         from inventory_levels il join locations l on l.id = il.location_id
        where il.brand_id = $1 and l.is_active
        group by il.variant_id),
     sold as (
       select ol.variant_id, sum(ol.net_quantity)::int as units
         from order_lines ol join orders o on o.id = ol.order_id
        where o.brand_id = $1 and o.created_at > now() - interval '28 days' and o.cancelled_at is null
          and o.channel <> 'wholesale'
        group by ol.variant_id)
     select p.id as product_id, coalesce(v.color, '') as color, p.title, p.handle, p.category, p.image_url,
            min(v.price)::text as price,
            (array_agg(v.shopify_id order by coalesce(s.online, 0) desc, v.shopify_id))[1] as variant_gid,
            p.created_at_shopify as launched_at,
            exists (select 1 from unnest(p.tags) t where lower(t) = 'new') as tagged_new,
            count(*)::int as sizes_total,
            (count(*) filter (where coalesce(s.online, 0) > 0))::int as sizes_online,
            array_remove(array_agg(case when coalesce(s.online, 0) = 0 then coalesce(v.size, '') end), null) as sizes_out,
            coalesce(sum(s.online), 0)::int as units_online,
            coalesce(sum(s.total), 0)::int as units_total,
            coalesce(sum(d.units), 0)::int as units_28d
       from products p
       join variants v on v.product_id = p.id
       left join stock s on s.variant_id = v.id
       left join sold d on d.variant_id = v.id
      where p.brand_id = $1 and coalesce(p.status, 'ACTIVE') = 'ACTIVE'
        and ($2::text is null or p.category = $2::text)
      group by p.id, coalesce(v.color, '')`,
    [brandId, options.category ?? null],
    db,
  );
  const keySizes = await loadKeySizes(brandId, db);
  return rows.map((r) => ({
    key: `${r.product_id}|${r.color}`,
    productId: r.product_id,
    color: r.color,
    title: r.title,
    handle: r.handle,
    category: r.category,
    imageUrl: r.image_url,
    price: r.price === null ? null : Number(r.price),
    variantGid: r.variant_gid,
    launchedAt: r.launched_at,
    taggedNew: r.tagged_new,
    sizesTotal: r.sizes_total,
    sizesOnline: r.sizes_online,
    unitsOnline: r.units_online,
    unitsTotal: r.units_total,
    weeklyUnits: r.units_28d / 4,
    keySizesOut: r.sizes_out.filter((size) => keySizes.get(r.category ?? "")?.has(size)),
  }));
}

/** The core of a size curve: the fewest sizes that make up 60% of a category's units. */
export const KEY_SIZE_SHARE = 0.6;

export function keySizesFrom(units: { size: string; units: number }[]) {
  const total = units.reduce((s, u) => s + u.units, 0);
  const out = new Set<string>();
  let covered = 0;
  for (const u of [...units].sort((p, q) => q.units - p.units || p.size.localeCompare(q.size))) {
    if (total <= 0 || covered / total >= KEY_SIZE_SHARE) break;
    out.add(u.size);
    covered += u.units;
  }
  return out;
}

/** Key sizes by category, from the last 26 weeks of store and online sales. */
export async function loadKeySizes(brandId: string, db?: Queryable) {
  const rows = await query<{ category: string; size: string; units: number }>(
    `select coalesce(p.category, '') as category, coalesce(v.size, '') as size, sum(ol.net_quantity)::int as units
       from order_lines ol join orders o on o.id = ol.order_id
       join variants v on v.id = ol.variant_id join products p on p.id = v.product_id
      where o.brand_id = $1 and o.cancelled_at is null and o.channel in ('online', 'pos')
        and o.created_at > now() - interval '26 weeks' and v.size is not null
      group by 1, 2 having sum(ol.net_quantity) > 0`,
    [brandId],
    db,
  );
  const byCategory = new Map<string, { size: string; units: number }[]>();
  for (const r of rows) byCategory.set(r.category, [...(byCategory.get(r.category) ?? []), { size: r.size, units: r.units }]);
  return new Map([...byCategory.entries()].map(([c, u]) => [c, keySizesFrom(u)]));
}

/** Retail and online sales by style, colour, region and hour. Wholesale orders say nothing about shoppers, so they are left out. */
export async function loadSales(brandId: string, policy: MerchPolicy, db?: Queryable): Promise<SaleBucket[]> {
  const hours = Math.max(24 * 7, policy.justSoldHours, Math.round(policy.halfLifeHours * 4));
  const rows = await query<{ product_id: string; color: string; region_code: string | null; last_at: Date; units: number }>(
    `select v.product_id, coalesce(v.color, '') as color, o.region_code, max(o.created_at) as last_at, sum(ol.net_quantity)::int as units
       from order_lines ol
       join orders o on o.id = ol.order_id
       join variants v on v.id = ol.variant_id
      where o.brand_id = $1 and o.created_at > now() - make_interval(hours => $2::int)
        and o.cancelled_at is null and o.channel <> 'wholesale' and ol.net_quantity > 0
      group by v.product_id, coalesce(v.color, ''), o.region_code, date_trunc('hour', o.created_at)`,
    [brandId, hours],
    db,
  );
  return rows.map((r) => ({ key: `${r.product_id}|${r.color}`, regionCode: r.region_code, lastAt: r.last_at, units: r.units }));
}

/** Fourteen days of online engagement by style, colour, region and hour, every source added together. */
export async function loadEngagement(brandId: string, db?: Queryable): Promise<EngagementBucket[]> {
  const rows = await query<{ product_id: string; color: string; region_code: string | null; hour: Date; impressions: number; views: number; adds: number; purchases: number }>(
    `select product_id, color, region_code, hour,
            sum(impressions)::int as impressions, sum(views)::int as views, sum(adds)::int as adds, sum(purchases)::int as purchases
       from engagement_buckets
      where brand_id = $1 and hour > now() - interval '14 days'
      group by product_id, color, region_code, hour`,
    [brandId],
    db,
  );
  return rows.map((r) => ({
    key: `${r.product_id}|${r.color}`,
    regionCode: r.region_code,
    hour: r.hour,
    impressions: r.impressions,
    views: r.views,
    adds: r.adds,
    purchases: r.purchases,
  }));
}

/** Where engagement came from in the last 14 days, for the page to say so. */
export async function engagementSources(brandId: string, db?: Queryable): Promise<string[]> {
  const rows = await query<{ source: string }>(
    `select distinct source from engagement_buckets where brand_id = $1 and hour > now() - interval '14 days' order by 1`,
    [brandId],
    db,
  );
  return rows.map((r) => r.source);
}

export async function loadOverrides(brandId: string, db?: Queryable): Promise<MerchOverride[]> {
  const rows = await query<{ id: string; product_id: string; color: string; region_code: string | null; action: MerchOverride["action"]; created_at: Date }>(
    `select id, product_id, color, region_code, action, created_at from merch_overrides
      where brand_id = $1 and (ends_at is null or ends_at > now())`,
    [brandId],
    db,
  );
  return rows.map((r) => ({ id: r.id, productId: r.product_id, color: r.color, regionCode: r.region_code, action: r.action, createdAt: r.created_at }));
}

/** The full ranking for one region of a brand ("" or null for everywhere). */
export async function rankForBrand(
  brandId: string,
  options: { regionCode?: string | null; category?: string | null; now?: Date } = {},
  db?: Queryable,
) {
  const [regions, policy, items, overrides] = await Promise.all([
    loadRegions(brandId, db),
    loadMerchPolicy(brandId, db),
    loadMerchItems(brandId, { category: options.category }, db),
    loadOverrides(brandId, db),
  ]);
  const [sales, engagement, frontDoors] = await Promise.all([
    loadSales(brandId, policy, db),
    loadEngagement(brandId, db),
    loadFrontDoors(brandId, db),
  ]);
  const region = options.regionCode ? regionFor(options.regionCode, regions) : null;
  const ranking = rankRegion({ items, sales, engagement, frontDoors, overrides, regions, region, policy, now: options.now ?? new Date() });
  return { ranking, regions, policy };
}

export type RecentSale = {
  at: Date;
  title: string;
  color: string | null;
  size: string | null;
  units: number;
  where: string;
  regionCode: string | null;
  imageUrl: string | null;
  handle: string | null;
};

/** The latest retail and online sales, in one region or everywhere. */
export async function recentSales(brandId: string, region: Region | null, regions: Region[], limit = 12, db?: Queryable): Promise<RecentSale[]> {
  const rows = await query<{ at: Date; title: string; color: string | null; size: string | null; units: number; location: string | null; channel: string; region_code: string | null; image_url: string | null; handle: string | null }>(
    `select o.created_at as at, p.title, v.color, v.size, ol.net_quantity as units, l.name as location, o.channel, o.region_code, p.image_url, p.handle
       from order_lines ol
       join orders o on o.id = ol.order_id
       join variants v on v.id = ol.variant_id
       join products p on p.id = v.product_id
       left join locations l on l.id = o.location_id
      where o.brand_id = $1 and o.created_at > now() - interval '7 days' and o.cancelled_at is null
        and o.channel <> 'wholesale' and ol.net_quantity > 0
      order by o.created_at desc
      limit 400`,
    [brandId],
    db,
  );
  return rows
    .filter((r) => !region || regionFor(r.region_code, regions)?.code === region.code)
    .slice(0, limit)
    .map((r) => ({
      at: r.at,
      title: r.title,
      color: r.color,
      size: r.size,
      units: r.units,
      where: r.location ?? (r.channel === "online" ? "Online" : "Other"),
      regionCode: r.region_code,
      imageUrl: r.image_url,
      handle: r.handle,
    }));
}

/** Front doors from the Marketing tab's scores: families with enough first-time buyers that bring them back. */
export async function loadFrontDoors(brandId: string, db?: Queryable): Promise<FrontDoors> {
  const [rows, model] = await Promise.all([
    query<{ product_id: string; lift: string }>(
      `select unnest(product_ids) as product_id, lift from style_retention
        where brand_id = $1 and first_buyers >= $2 and lift >= $3`,
      [brandId, FRONT_DOOR.minBuyers, FRONT_DOOR.lift],
      db,
    ),
    queryOne<{ regions: { code: string; returningShare: number }[] | null }>(`select notes->'regions' as regions from ltv_models where brand_id = $1`, [brandId], db),
  ]);
  return {
    lifts: new Map(rows.map((r) => [r.product_id, Number(r.lift)])),
    returningShare: new Map((model?.regions ?? []).map((r) => [r.code, r.returningShare])),
  };
}
