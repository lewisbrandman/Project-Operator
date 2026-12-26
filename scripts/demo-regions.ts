import "./_env";
import { createHash } from "node:crypto";
import { closePool, query, queryOne } from "../src/lib/db";
import { refreshCustomerValues } from "../src/lib/marketing/customers";
import { ensureRegions } from "../src/lib/merch/load";
import { residents } from "../src/lib/merch/regions";
import { clearPageCache } from "../src/lib/page-cache";

/**
 * Gives a demo brand's newer regions some made-up activity. The demo's online
 * orders, site engagement and visits were made in the places it has stores;
 * when the brand's regions grow to the biggest markets, those start empty.
 * This moves a share of each country's online customers (all of a customer's
 * online orders together), engagement and visits into the empty regions,
 * weighted by how many people live there. Stores' sales stay where they are.
 *
 *   npx tsx scripts/demo-regions.ts            (the demo user's brand)
 *   npx tsx scripts/demo-regions.ts --brand-id <uuid>
 */
const SHARE = 0.3;

/** A number in [0, 1) from a string, the same every time. */
function unit(text: string) {
  return parseInt(createHash("sha256").update(text).digest("hex").slice(0, 8), 16) / 2 ** 32;
}

function picker(codes: string[]) {
  const weights = codes.map((c) => Math.max(residents(c), 0.1));
  const total = weights.reduce((a, b) => a + b, 0);
  return (u: number) => {
    let left = u * total;
    for (let i = 0; i < codes.length; i++) {
      left -= weights[i]!;
      if (left < 0) return codes[i]!;
    }
    return codes[codes.length - 1]!;
  };
}

/** Where a row moves, or null when it stays: a share of each country's rows, picked by key. */
function mover(empty: Map<string, string[]>) {
  const picks = new Map([...empty].map(([country, codes]) => [country, picker(codes)]));
  return (region: string | null, key: string): string | null => {
    if (!region) return null;
    const pick = picks.get(region.split("-")[0]!);
    if (!pick || unit(`move|${key}`) >= SHARE) return null;
    return pick(unit(`where|${key}`));
  };
}

export async function spreadDemoRegions(brandId: string, now = new Date()) {
  const regions = await ensureRegions(brandId);
  const active = await query<{ code: string }>(
    `select distinct region_code as code from orders
      where brand_id = $1 and channel = 'online' and region_code is not null and created_at > $2::timestamptz - interval '365 days'`,
    [brandId, now],
  );
  const busy = new Set(active.map((a) => a.code));
  const empty = new Map<string, string[]>();
  for (const r of regions) {
    if (!r.code.includes("-") || r.matches.some((m) => busy.has(m))) continue;
    const country = r.code.split("-")[0]!;
    empty.set(country, [...(empty.get(country) ?? []), r.code]);
  }
  if (empty.size === 0) return { regions: 0, orders: 0, buckets: 0, visits: 0 };
  const moveTo = mover(empty);

  // Online orders, a whole customer at a time.
  const orders = await query<{ id: string; region_code: string; who: string }>(
    `select id, region_code, coalesce(customer_ref, id::text) as who from orders
      where brand_id = $1 and channel = 'online' and region_code is not null`,
    [brandId],
  );
  const orderMoves = orders.flatMap((o) => {
    const to = moveTo(o.region_code, `customer|${o.who}|${o.region_code}`);
    return to ? [{ id: o.id, to }] : [];
  });
  for (let i = 0; i < orderMoves.length; i += 5000) {
    const part = orderMoves.slice(i, i + 5000);
    await query(
      `update orders o set region_code = m.dest from unnest($2::uuid[], $3::text[]) as m(id, dest)
        where o.brand_id = $1 and o.id = m.id`,
      [brandId, part.map((m) => m.id), part.map((m) => m.to)],
    );
  }

  // Engagement: moved rows can land on a key that is already there, so the brand's rows are rebuilt.
  const buckets = await query<{ product_id: string; color: string; region_code: string | null; hour: Date; source: string; impressions: number; views: number; adds: number; purchases: number }>(
    `select product_id, color, region_code, hour, source, impressions, views, adds, purchases from engagement_buckets where brand_id = $1`,
    [brandId],
  );
  let bucketMoves = 0;
  const merged = new Map<string, (typeof buckets)[number]>();
  for (const b of buckets) {
    const to = moveTo(b.region_code, `bucket|${b.product_id}|${b.color}|${b.region_code}|${b.hour.toISOString()}`);
    if (to) bucketMoves++;
    const row = { ...b, region_code: to ?? b.region_code };
    const key = `${row.product_id}|${row.color}|${row.region_code ?? "*"}|${row.hour.toISOString()}|${row.source}`;
    const had = merged.get(key);
    if (had) {
      had.impressions += row.impressions;
      had.views += row.views;
      had.adds += row.adds;
      had.purchases += row.purchases;
    } else merged.set(key, row);
  }
  if (bucketMoves) {
    await query(`delete from engagement_buckets where brand_id = $1`, [brandId]);
    const rows = [...merged.values()];
    for (let i = 0; i < rows.length; i += 5000) {
      await query(
        `insert into engagement_buckets (brand_id, product_id, color, region_code, hour, source, impressions, views, adds, purchases)
         select $1, r.product_id, r.color, r.region_code, r.hour, r.source, r.impressions, r.views, r.adds, r.purchases
           from jsonb_to_recordset($2::jsonb) as r(product_id uuid, color text, region_code text, hour timestamptz, source text,
                                                   impressions int, views int, adds int, purchases int)`,
        [brandId, JSON.stringify(rows.slice(i, i + 5000))],
      );
    }
  }

  // Visits on the site, a whole shopper at a time.
  const visits = await query<{ id: string; region_code: string; shopper: string }>(
    `select id, region_code, shopper from shopper_visits where brand_id = $1 and region_code is not null`,
    [brandId],
  );
  const visitMoves = visits.flatMap((v) => {
    const to = moveTo(v.region_code, `shopper|${v.shopper}|${v.region_code}`);
    return to ? [{ id: v.id, to }] : [];
  });
  for (let i = 0; i < visitMoves.length; i += 5000) {
    const part = visitMoves.slice(i, i + 5000);
    await query(
      `update shopper_visits v set region_code = m.dest from unnest($2::uuid[], $3::text[]) as m(id, dest)
        where v.brand_id = $1 and v.id = m.id`,
      [brandId, part.map((m) => m.id), part.map((m) => m.to)],
    );
  }

  // Customers' home regions and each region's returning share are read from orders.
  if (orderMoves.length) await refreshCustomerValues(brandId, now);
  await query(`analyze orders, engagement_buckets, shopper_visits`);
  await clearPageCache(brandId);
  return { regions: [...empty.values()].flat().length, orders: orderMoves.length, buckets: bucketMoves, visits: visitMoves.length };
}

async function main() {
  const idArg = process.argv.indexOf("--brand-id");
  const brandId =
    idArg > 0
      ? process.argv[idArg + 1]!
      : (await queryOne<{ id: string }>(`select id from brands where is_demo order by created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand");
  const asOf = await queryOne<{ demo_as_of: Date | null }>(`select demo_as_of from brands where id = $1`, [brandId]);
  const r = await spreadDemoRegions(brandId, asOf?.demo_as_of ? new Date(asOf.demo_as_of) : new Date());
  console.log(`Demo regions: ${r.regions} new regions given ${r.orders} online orders, ${r.buckets} engagement rows and ${r.visits} visits.`);
}

if (process.argv[1]?.endsWith("demo-regions.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
