import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { refreshCustomerValues } from "../src/lib/marketing/customers";

/**
 * Made-up customers behind a demo brand's store and online orders, so the
 * Marketing tab has someone to score. Wholesale orders are left alone.
 *
 * Each customer buys at their own pace and may stop after any order, as the
 * modified BG/NBD model assumes. Orders are handed, in time order, to the
 * customer in that region whose next purchase is due; when none is due, a new
 * customer arrives. Online orders almost always carry the customer; store
 * orders do only when the customer gives an email at the till.
 *
 * Some style families are given a story: a few bring buyers back more than
 * most, a few rarely do, and two are marked down hard and recruit
 * discount-led buyers who seldom return. The numbers are invented; the
 * styles are the demo catalog's.
 *
 *   npx tsx scripts/demo-customers.ts            (the demo user's brand)
 *   npx tsx scripts/demo-customers.ts --brand-id <uuid>
 */

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gamma(shape, scale), Marsaglia and Tsang. */
function gamma(rand: () => number, shape: number, scale: number): number {
  if (shape < 1) return gamma(rand, shape + 1, scale) * Math.pow(rand(), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    if (Math.log(rand() || 1e-12) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v * scale;
  }
}

/** A min-heap of customers by when they next buy. */
class DueQueue {
  private items: { due: number; id: number }[] = [];
  get size() {
    return this.items.length;
  }
  peek() {
    return this.items[0];
  }
  push(item: { due: number; id: number }) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.due <= a[i]!.due) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop()!;
    if (a.length && top) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.due < a[m]!.due) m = l;
        if (r < a.length && a[r]!.due < a[m]!.due) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

const WEEK = 7 * 86_400_000;

export async function seedDemoCustomers(brandId: string, now = new Date()) {
  const rand = rng(20261219);
  await query(`update orders set customer_ref = null where brand_id = $1`, [brandId]);

  // The stories, picked from the catalog's core families (not new drops).
  const families = (
    await query<{ family: string }>(
      `select distinct lower(btrim(p.title)) as family from products p
        where p.brand_id = $1 and not ('new' = any(p.tags)) order by 1`,
      [brandId],
    )
  ).map((f) => f.family);
  const shuffled = [...families].sort(() => rand() - 0.5);
  const frontDoors = new Set(shuffled.slice(0, 3));
  const oneAndDone = new Set(shuffled.slice(3, 6));
  const markdown = new Set(shuffled.slice(6, 8));

  // The markdown families sold mostly at 35% off outside wholesale.
  await query(
    `update order_lines l set net_amount = round(v.price * l.net_quantity * 0.65, 2)
       from variants v, products p, orders o
      where l.brand_id = $1 and v.id = l.variant_id and p.id = v.product_id and o.id = l.order_id
        and o.channel <> 'wholesale' and lower(btrim(p.title)) = any($2::text[])
        and abs(hashtext(l.id::text)) % 10 < 7`,
    [brandId, [...markdown]],
  );

  const orders = await query<{ id: string; channel: string; created_at: Date; region_code: string | null; families: string[]; deep: boolean }>(
    `select o.id, o.channel, o.created_at, o.region_code,
            array_agg(distinct lower(btrim(p.title))) as families,
            bool_or(v.price > 0 and l.net_quantity > 0 and l.net_amount / l.net_quantity <= v.price * 0.7) as deep
       from orders o
       join order_lines l on l.order_id = o.id
       join variants v on v.id = l.variant_id
       join products p on p.id = v.product_id
      where o.brand_id = $1 and o.channel in ('online', 'pos')
      group by o.id
      order by o.created_at, o.id`,
    [brandId],
  );

  type Customer = { lambda: number; p: number; till: boolean };
  const customers: Customer[] = [];
  const queues = new Map<string, DueQueue>();
  const assigned: { id: string; ref: string }[] = [];

  for (const o of orders) {
    const t = new Date(o.created_at).getTime();
    const region = o.region_code ?? "none";
    let queue = queues.get(region);
    if (!queue) queues.set(region, (queue = new DueQueue()));
    let id: number;
    if (queue.size && queue.peek()!.due <= t) {
      id = queue.pop()!.id;
    } else {
      // A new customer, shaped by their first basket.
      let lambda = gamma(rand, 1.1, 1 / 15); // orders a week while active: about one every 14 weeks
      const ga = gamma(rand, 1.3, 1);
      let p = ga / (ga + gamma(rand, 2.7, 1)); // chance of stopping after each order: about a third
      if (o.families.some((f) => frontDoors.has(f))) {
        lambda *= 1.8;
        p *= 0.5;
      }
      if (o.families.some((f) => oneAndDone.has(f))) {
        lambda *= 0.7;
        p *= 1.5;
      }
      if (o.deep) p *= 1.4;
      if (o.channel === "pos") p *= 0.85;
      const month = new Date(o.created_at).getUTCMonth();
      if (month >= 10) lambda *= 0.85;
      id = customers.length;
      customers.push({ lambda, p: Math.min(0.95, p), till: rand() < 0.6 });
    }
    const c = customers[id]!;
    const identified = o.channel === "online" ? rand() < 0.97 : rand() < (c.till ? 0.92 : 0.08);
    if (identified) assigned.push({ id: o.id, ref: `gid://shopify/Customer/${7_400_000_000 + id}` });
    if (rand() >= c.p) queue.push({ due: t + (-Math.log(rand() || 1e-12) / c.lambda) * WEEK, id });
  }

  for (let i = 0; i < assigned.length; i += 5000) {
    await query(
      `update orders o set customer_ref = r.ref from jsonb_to_recordset($2::jsonb) as r(id uuid, ref text)
        where o.brand_id = $1 and o.id = r.id`,
      [brandId, JSON.stringify(assigned.slice(i, i + 5000))],
    );
  }
  const result = await refreshCustomerValues(brandId, now);
  return {
    orders: orders.length,
    identified: assigned.length,
    customers: new Set(assigned.map((a) => a.ref)).size,
    scored: result.customers,
    stories: { frontDoors: [...frontDoors], oneAndDone: [...oneAndDone], markdown: [...markdown] },
  };
}

async function main() {
  const flag = process.argv.indexOf("--brand-id");
  const brandId =
    flag > 0
      ? process.argv[flag + 1]!
      : (await queryOne<{ id: string }>(`select b.id from brands b where b.is_demo order by b.created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand. Run npm run db:seed-demo first.");
  const out = await seedDemoCustomers(brandId);
  console.log(`${out.customers} demo customers on ${out.identified} of ${out.orders} orders; ${out.scored} scored.`);
  console.log(`Stories: front doors ${out.stories.frontDoors.join(", ")}; one and done ${out.stories.oneAndDone.join(", ")}; marked down ${out.stories.markdown.join(", ")}.`);
}

if (process.argv[1]?.endsWith("demo-customers.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(closePool);
}
