import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { armFor } from "../src/lib/marketing/visits";

/**
 * Made-up anonymous visits for a demo brand: 14 days of shoppers browsing the
 * site, as the Operator pixel would record them. Each visit has a first page,
 * a source, the styles viewed in order, and sometimes a purchase.
 *
 * Some patterns are planted so the Shoppers view has something to find: a
 * few styles make a strong first look and a few a weak one, five pairs of
 * styles where viewing the first leads to buying the second, return visits
 * that buy more, and a small edge for shoppers shown their own order over the
 * tenth held back. All of it is invented, like the rest of the demo.
 *
 *   npx tsx scripts/demo-visits.ts            (the demo brand)
 *   npx tsx scripts/demo-visits.ts --brand-id <uuid>
 */

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGIONS: [string, number][] = [
  ["CA-ON", 0.24], ["US-NY", 0.14], ["CA-QC", 0.1], ["US-CA", 0.1], ["CA-BC", 0.07], ["US-FL", 0.07],
  ["US-IL", 0.06], ["US-TX", 0.06], ["CA-AB", 0.05], ["US-AZ", 0.04], ["US-NJ", 0.04], ["US-MA", 0.03],
];
const SOURCES: [string, number, number][] = [
  // source, share of visits, how well it buys
  ["search", 0.34, 1.0], ["social", 0.24, 0.55], ["direct", 0.24, 1.25], ["email", 0.1, 1.7], ["other", 0.08, 0.8],
];
/** Which categories go together, for the planted pairs. */
const COMPLEMENTS: [string, string][] = [["Polos", "Shorts"], ["Tees", "Pants"], ["Fleece", "Fleece"], ["Swim", "Tees"], ["Shirts", "Pants"]];

type P = { id: string; title: string; category: string; price: number; color: string; weight: number; appeal: number };

export async function seedDemoVisits(brandId: string, now = new Date(), options: { visitsPerDay?: number } = {}) {
  const rand = rng(20261220);
  const pick = <T,>(items: [T, number][]): T => {
    let x = rand() * items.reduce((s, [, w]) => s + w, 0);
    for (const [v, w] of items) if ((x -= w) <= 0) return v;
    return items[items.length - 1]![0];
  };
  await query(`delete from shopper_visits where brand_id = $1`, [brandId]);

  const products: P[] = (
    await query<{ id: string; title: string; category: string; price: string; color: string; units: number }>(
      `select p.id, p.title, coalesce(p.category, 'Other') as category, max(v.price) as price, min(v.color) as color,
              coalesce((select sum(l.net_quantity) from order_lines l join variants x on x.id = l.variant_id join orders o on o.id = l.order_id
                         where x.product_id = p.id and o.channel = 'online' and o.created_at > $2::timestamptz - interval '28 days'), 0)::int as units
         from products p join variants v on v.product_id = p.id
        where p.brand_id = $1 and upper(coalesce(p.status, 'ACTIVE')) = 'ACTIVE'
        group by p.id order by p.title`,
      [brandId, now],
    )
  ).map((p) => ({ id: p.id, title: p.title, category: p.category, price: Number(p.price), color: p.color, weight: 3 + p.units, appeal: 1 }));
  if (!products.length) return { visits: 0, events: 0 };

  // Stories: strong and weak first looks, and pairs.
  const shuffled = [...products].sort(() => rand() - 0.5);
  for (const p of shuffled.slice(0, 4)) p.appeal = 2.1;
  for (const p of shuffled.slice(4, 8)) p.appeal = 0.4;
  const pairs = new Map<string, string>();
  for (const [a, b] of COMPLEMENTS) {
    const from = shuffled.find((p) => p.category === a && !pairs.has(p.id));
    const to = shuffled.find((p) => p.category === b && p.id !== from?.id && ![...pairs.values()].includes(p.id));
    if (from && to) pairs.set(from.id, to.id);
  }
  const byCategory = new Map<string, P[]>();
  for (const p of products) byCategory.set(p.category, [...(byCategory.get(p.category) ?? []), p]);
  const categories = [...byCategory.keys()].map((c): [string, number] => [c, byCategory.get(c)!.reduce((s, p) => s + p.weight, 0)]);
  const popular = (pool: P[]) => pick(pool.map((p): [P, number] => [p, p.weight]));

  const perDay = options.visitsPerDay ?? 2400;
  const shoppers: string[] = [];
  const visits: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const hex = () => Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16)).join("");

  for (let day = 14; day >= 1; day--) {
    for (let i = 0; i < perDay; i++) {
      const start = new Date(now.getTime() - day * 86_400_000 + Math.floor(rand() * 86_400_000));
      if (start > now) continue;
      const back = shoppers.length > 200 && rand() < 0.28;
      const shopper = back ? shoppers[Math.floor(rand() * shoppers.length)]! : hex();
      if (!back) shoppers.push(shopper);
      const arm = armFor(shopper);
      const sourceRow = pick(SOURCES.map((s): [(typeof SOURCES)[number], number] => [s, s[1]]));
      const r = rand();
      const category = pick(categories);
      const landing = r < 0.34 ? "home" : r < 0.7 ? `collection:${category.toLowerCase()}` : r < 0.92 ? "product" : r < 0.95 ? "search" : "other";

      // What they look at, in order.
      const first = landing.startsWith("collection:") ? popular(byCategory.get(category)!) : popular(products);
      const viewed: P[] = [first];
      const more = Math.floor(-Math.log(rand() || 1e-9) * 2.4);
      for (let k = 0; k < more; k++) {
        const last = viewed[viewed.length - 1]!;
        const partner = pairs.get(last.id);
        const next = partner && rand() < 0.3 ? products.find((p) => p.id === partner)! : rand() < 0.6 ? popular(byCategory.get(last.category)!) : popular(products);
        viewed.push(next);
      }

      // Whether they buy, and what.
      let p = 0.021 * first.appeal * sourceRow[2] * Math.min(2.2, 0.75 + 0.12 * viewed.length);
      if (back) p *= 1.9;
      if (arm === "ruled") p *= 1.08;
      const bought: P[] = [];
      if (rand() < Math.min(0.5, p)) {
        const partnerOf = viewed.map((v) => pairs.get(v.id)).find(Boolean);
        if (partnerOf && rand() < 0.55) bought.push(products.find((x) => x.id === partnerOf)!);
        const choice = viewed[Math.floor(rand() * viewed.length)]!;
        if (!bought.length || rand() < 0.35) bought.push(choice);
      }
      const carted = bought.length ? bought : rand() < 0.07 ? [viewed[viewed.length - 1]!] : [];

      const id = crypto.randomUUID();
      let at = start.getTime();
      for (const v of viewed) {
        at += (20 + rand() * 120) * 1000;
        events.push({ visit_id: id, at: new Date(at).toISOString(), kind: "view", product_id: v.id, color: v.color ?? "", qty: 1 });
      }
      for (const c of carted) events.push({ visit_id: id, at: new Date((at += 30_000)).toISOString(), kind: "add", product_id: c.id, color: c.color ?? "", qty: 1 });
      for (const b of bought) events.push({ visit_id: id, at: new Date((at += 90_000)).toISOString(), kind: "purchase", product_id: b.id, color: b.color ?? "", qty: 1 });
      visits.push({
        id, shopper, arm, region_code: pick(REGIONS), started_at: start.toISOString(), last_at: new Date(Math.min(at, now.getTime())).toISOString(),
        landing, source: sourceRow[0], return_visit: back, first_product_id: first.id, first_color: first.color ?? "",
        views: viewed.length, adds: carted.length, purchased: bought.length > 0, revenue: bought.reduce((s, b) => s + b.price, 0),
      });
    }
  }

  for (let i = 0; i < visits.length; i += 5000) {
    await query(
      `insert into shopper_visits (id, brand_id, shopper, arm, region_code, started_at, last_at, landing, source, return_visit, first_product_id, first_color, views, adds, purchased, revenue)
       select r.id, $1, r.shopper, r.arm, r.region_code, r.started_at, r.last_at, r.landing, r.source, r.return_visit, r.first_product_id, r.first_color, r.views, r.adds, r.purchased, r.revenue
         from jsonb_to_recordset($2::jsonb) as r(id uuid, shopper text, arm text, region_code text, started_at timestamptz, last_at timestamptz, landing text, source text,
              return_visit boolean, first_product_id uuid, first_color text, views int, adds int, purchased boolean, revenue numeric)`,
      [brandId, JSON.stringify(visits.slice(i, i + 5000))],
    );
  }
  for (let i = 0; i < events.length; i += 20000) {
    await query(
      `insert into visit_events (visit_id, brand_id, at, kind, product_id, color, qty)
       select r.visit_id, $1, r.at, r.kind, r.product_id, r.color, r.qty
         from jsonb_to_recordset($2::jsonb) as r(visit_id uuid, at timestamptz, kind text, product_id uuid, color text, qty int)`,
      [brandId, JSON.stringify(events.slice(i, i + 20000))],
    );
  }
  return {
    visits: visits.length,
    events: events.length,
    stories: {
      strong: shuffled.slice(0, 4).map((p) => p.title),
      weak: shuffled.slice(4, 8).map((p) => p.title),
      pairs: [...pairs.entries()].map(([a, b]) => `${products.find((p) => p.id === a)!.title} → ${products.find((p) => p.id === b)!.title}`),
    },
  };
}

async function main() {
  const flag = process.argv.indexOf("--brand-id");
  const brandId =
    flag > 0 ? process.argv[flag + 1]! : (await queryOne<{ id: string }>(`select b.id from brands b where b.is_demo order by b.created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand. Run npm run db:seed-demo first.");
  const out = await seedDemoVisits(brandId);
  console.log(`${out.visits} demo visits, ${out.events} events.`);
  console.log(`Stories: strong first looks ${out.stories?.strong.join(", ")}; weak ${out.stories?.weak.join(", ")}; pairs ${out.stories?.pairs.join("; ")}.`);
}

if (process.argv[1]?.endsWith("demo-visits.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(closePool);
}
