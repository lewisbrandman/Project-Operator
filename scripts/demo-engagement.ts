import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";

/**
 * Made-up online engagement for a demo brand: 14 days of collection
 * impressions, product views and adds to cart for every style and colour, by
 * region, as the Operator pixel would count them. Purchases are the brand's
 * own (demo) online orders, so the funnel ends where the sales do.
 *
 * Some styles are given a story so the signals have something to find: a few
 * convert well but get little exposure, a few get looked at a lot but rarely
 * added, a few get carted but not bought. New drops rise on their own.
 *
 *   npx tsx scripts/demo-engagement.ts            (the demo user's brand)
 *   npx tsx scripts/demo-engagement.ts --brand-id <uuid>
 */

// Where online shoppers browse from, roughly as they buy.
const REGION_SHARE: [string | null, number][] = [
  ["CA-ON", 0.22], ["US-NY", 0.12], ["CA-QC", 0.1], ["US-CA", 0.1], ["CA-BC", 0.07], ["US-FL", 0.07],
  ["US-IL", 0.05], ["US-TX", 0.06], ["CA-AB", 0.05], ["US-AZ", 0.04], ["US-NJ", 0.05], ["US-MA", 0.04], [null, 0.03],
];

/** A small deterministic generator per style, so a re-run tells the same story. */
function rng(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();

type Story = "under_seen" | "looked_not_bought" | "carted_not_bought" | "plain";

export async function seedDemoEngagement(brandId: string, now = new Date()) {
  const items = await query<{ product_id: string; color: string; title: string; is_new: boolean; launched_at: Date | null; units_28d: number }>(
    `select p.id as product_id, coalesce(v.color, '') as color, p.title, 'new' = any(p.tags) as is_new, p.created_at_shopify as launched_at,
            coalesce(sum(ol.net_quantity) filter (where o.channel <> 'wholesale' and o.created_at > now() - interval '28 days'), 0)::int as units_28d
       from products p join variants v on v.product_id = p.id
       left join order_lines ol on ol.variant_id = v.id
       left join orders o on o.id = ol.order_id and o.cancelled_at is null
      where p.brand_id = $1
      group by p.id, coalesce(v.color, '')
      order by p.title, 2`,
    [brandId],
  );
  const online = await query<{ product_id: string; color: string; region_code: string | null; day: number; units: number }>(
    `select v.product_id, coalesce(v.color, '') as color, nullif(o.region_code, '') as region_code,
            floor(extract(epoch from (now() - o.created_at)) / 86400)::int as day, sum(ol.net_quantity)::int as units
       from orders o join order_lines ol on ol.order_id = o.id join variants v on v.id = ol.variant_id
      where o.brand_id = $1 and o.channel = 'online' and o.cancelled_at is null and o.created_at > now() - interval '14 days'
      group by 1, 2, 3, 4`,
    [brandId],
  );
  const bought = new Map<string, number>();
  for (const r of online) bought.set(`${r.product_id}|${r.color}|${r.region_code ?? ""}|${r.day}`, r.units);

  // Give about one style in eight each story, picked by a stable shuffle; new drops keep their own.
  const order = items
    .filter((i) => !i.is_new)
    .map((i) => ({ i, k: rng(`${i.title}|${i.color}|story`)() }))
    .sort((a, b) => a.k - b.k)
    .map((x) => `${x.i.product_id}|${x.i.color}`);
  const share = Math.max(1, Math.round(order.length / 8));
  const story = new Map<string, Story>();
  order.slice(0, share).forEach((k) => story.set(k, "under_seen"));
  order.slice(share, 2 * share).forEach((k) => story.set(k, "looked_not_bought"));
  order.slice(2 * share, 3 * share).forEach((k) => story.set(k, "carted_not_bought"));

  const maxUnits = Math.max(1, ...items.map((i) => i.units_28d));
  const rows: Record<string, unknown>[] = [];
  const hourNow = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  for (const item of items) {
    const key = `${item.product_id}|${item.color}`;
    const r = rng(`${item.title}|${item.color}`);
    const s = story.get(key) ?? "plain";
    // Carted-not-bought styles get added a lot; their purchases are still only what the orders say.
    const addRate =
      s === "under_seen" ? between(r, 0.12, 0.16) : s === "looked_not_bought" ? between(r, 0.012, 0.02) : s === "carted_not_bought" ? between(r, 0.17, 0.22) : between(r, 0.05, 0.085);
    const clickRate = between(r, 0.035, 0.08);
    // How much of the site's traffic a style gets: popular styles sit higher on pages.
    const exposure = (0.35 + 0.9 * (item.units_28d / maxUnits)) * (s === "under_seen" ? 0.35 : s === "looked_not_bought" ? 2.6 : 1);
    const launched = item.launched_at ? item.launched_at.getTime() : 0;

    for (let day = 0; day < 14; day++) {
      const at = day === 0 ? hourNow : new Date(hourNow.getTime() - day * 86_400_000 - 6 * 3_600_000);
      if (item.is_new && launched && at.getTime() < launched) continue;
      // New drops get a launch-week burst.
      const lift = item.is_new ? 2.2 : 1;
      for (const [region, regionShare] of REGION_SHARE) {
        const purchases = bought.get(`${key}|${region ?? ""}|${day}`) ?? 0;
        const browsing = Math.round(regionShare * 130 * exposure * lift * between(r, 0.7, 1.3));
        const views = browsing + Math.round(purchases / Math.max(addRate, 0.05));
        if (!views && !purchases) continue;
        const adds = Math.max(purchases, Math.round(views * addRate * between(r, 0.8, 1.2)));
        const impressions = Math.round(views / clickRate);
        rows.push({ product_id: item.product_id, color: item.color, region_code: region, hour: at.toISOString(), impressions, views, adds, purchases });
      }
    }
  }

  await query(`delete from engagement_buckets where brand_id = $1`, [brandId]);
  for (let i = 0; i < rows.length; i += 2000) {
    await query(
      `insert into engagement_buckets (brand_id, product_id, color, region_code, hour, source, impressions, views, adds, purchases)
       select $1, r.product_id, r.color, r.region_code, date_trunc('hour', r.hour), 'pixel', r.impressions, r.views, r.adds, r.purchases
         from jsonb_to_recordset($2::jsonb) as r(product_id uuid, color text, region_code text, hour timestamptz, impressions int, views int, adds int, purchases int)
       on conflict (brand_id, product_id, color, coalesce(region_code, '*'), hour, source) do update
          set impressions = excluded.impressions, views = excluded.views, adds = excluded.adds, purchases = excluded.purchases`,
      [brandId, JSON.stringify(rows.slice(i, i + 2000))],
    );
  }
  return { buckets: rows.length, stories: [...story.values()].length };
}

async function main() {
  const i = process.argv.indexOf("--brand-id");
  const brandId =
    i >= 0
      ? process.argv[i + 1]!
      : (await queryOne<{ id: string }>(`select b.id from brands b where b.is_demo order by b.created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand. Run npm run db:seed-demo first.");
  const result = await seedDemoEngagement(brandId);
  console.log(`Engagement: ${result.buckets} hourly buckets; ${result.stories} styles given a story.`);
}

if (process.argv[1]?.endsWith("demo-engagement.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(closePool);
}
