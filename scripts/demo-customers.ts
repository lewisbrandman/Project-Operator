import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { refreshCustomerValues } from "../src/lib/marketing/customers";
import { guestRef, identityKey, identitySalt, upsertIdentities, type IdentityRecord } from "../src/lib/marketing/identity";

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
 * Before the seeded half-year, it adds two and a half years of earlier
 * orders (copies of the seeded baskets, fewer as the brand was smaller, with
 * three regions reached only in the last year or so), so the customer-base audit can
 * compare this year with last and customers have a past.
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

export const HISTORY_WEEKS = 130;
/** Regions the brand reached recently, by weeks before the seeded half-year. */
const NEW_REGIONS = new Map([
  ["US-TX", 44],
  ["US-AZ", 36],
  ["US-FL", 52],
]);

/**
 * Earlier orders for a demo brand, cloned from the seeded baskets that hold no
 * new-season styles. Volume grows from about half of today's toward today's,
 * with a holiday peak each year. Marked by a "demo-history/" Shopify id so a
 * rerun replaces them.
 */
async function seedHistory(brandId: string, rand: () => number) {
  await query(`delete from orders where brand_id = $1 and shopify_id like 'demo-history/%'`, [brandId]);
  const span = await queryOne<{ first: Date; last: Date }>(
    `select min(created_at) as first, max(created_at) as last from orders where brand_id = $1`,
    [brandId],
  );
  if (!span?.first) return { orders: 0, from: null as Date | null };
  const templates = await query<{ id: string; channel: string; location_id: string | null; region_code: string | null }>(
    `select o.id, o.channel, o.location_id, o.region_code from orders o
      where o.brand_id = $1 and o.cancelled_at is null
        and not exists (select 1 from order_lines l join variants v on v.id = l.variant_id join products p on p.id = v.product_id
                         where l.order_id = o.id and 'new' = any(p.tags))
        and exists (select 1 from order_lines l where l.order_id = o.id)`,
    [brandId],
  );
  const byChannel = new Map<string, typeof templates>();
  for (const t of templates) byChannel.set(t.channel, [...(byChannel.get(t.channel) ?? []), t]);
  const seededWeeks = Math.max(1, (new Date(span.last).getTime() - new Date(span.first).getTime()) / WEEK);
  const perWeek = new Map(
    (
      await query<{ channel: string; n: number }>(
        `select channel, count(*)::int as n from orders where brand_id = $1 and cancelled_at is null group by 1`,
        [brandId],
      )
    ).map((r) => [r.channel, r.n / seededWeeks]),
  );

  const start = new Date(span.first).getTime() - HISTORY_WEEKS * WEEK;
  const made: { id: string; template: string; channel: string; location_id: string | null; region_code: string | null; created_at: string; shopify_id: string }[] = [];
  for (let w = 0; w < HISTORY_WEEKS; w++) {
    const weekStart = start + w * WEEK;
    const growth = 0.5 + 0.4 * (w / HISTORY_WEEKS);
    const weekOfYear = Math.floor((new Date(weekStart).getTime() - Date.UTC(new Date(weekStart).getUTCFullYear(), 0, 1)) / WEEK);
    const holiday = 1 + 0.6 * Math.exp(-((weekOfYear - 48) ** 2) / 6);
    const weeksBeforeSeeded = HISTORY_WEEKS - w;
    for (const [channel, list] of byChannel) {
      const n = Math.round((perWeek.get(channel) ?? 0) * growth * holiday * (0.9 + 0.2 * rand()));
      for (let k = 0; k < n; k++) {
        const t = list[Math.floor(rand() * list.length)]!;
        // Before the brand reached a new region it had no store there and sold little online.
        const opened = t.region_code ? NEW_REGIONS.get(t.region_code) : undefined;
        if (opened !== undefined && weeksBeforeSeeded > opened && (channel !== "online" || rand() > 0.25)) continue;
        made.push({
          id: crypto.randomUUID(),
          template: t.id,
          channel,
          location_id: t.location_id,
          region_code: t.region_code,
          created_at: new Date(weekStart + rand() * WEEK).toISOString(),
          shopify_id: `demo-history/${made.length + 1}`,
        });
      }
    }
  }
  for (let i = 0; i < made.length; i += 5000) {
    const batch = JSON.stringify(made.slice(i, i + 5000));
    await query(
      `insert into orders (id, brand_id, shopify_id, channel, location_id, created_at, region_code)
       select r.id, $1, r.shopify_id, r.channel, r.location_id, r.created_at, r.region_code
         from jsonb_to_recordset($2::jsonb) as r(id uuid, shopify_id text, channel text, location_id uuid, created_at timestamptz, region_code text)`,
      [brandId, batch],
    );
    await query(
      `insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount)
       select $1, r.id, l.variant_id, l.quantity, l.net_quantity, l.net_amount
         from jsonb_to_recordset($2::jsonb) as r(id uuid, template uuid)
         join order_lines l on l.order_id = r.template`,
      [brandId, batch],
    );
  }
  return { orders: made.length, from: new Date(start) };
}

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

  const history = await seedHistory(brandId, rand);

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

  // Records, as a shop would hold them. Most people have one. Some have a second
  // record made at the till, under a differently spelled name: the same email
  // typed again, or a mistyped email with the right phone. Some online orders
  // are guest checkouts, known only by their email. Made-up emails and phones
  // become salted keys at once, as real ones would.
  type Customer = { lambda: number; p: number; till: boolean; orders: number; tillRecord: boolean; tillPhoneOnly: boolean };
  const customers: Customer[] = [];
  const queues = new Map<string, DueQueue>();
  const assigned: { id: string; ref: string }[] = [];
  const salt = await identitySalt(brandId);
  const mainRef = (id: number) => `gid://shopify/Customer/${7_400_000_000 + id}`;
  const tillRef = (id: number) => `gid://shopify/Customer/${7_600_000_000 + id}`;
  const emailKey = (id: number) => identityKey(salt, "email", `customer${id}@example.test`)!;
  const phoneKey = (id: number) => identityKey(salt, "phone", `+1 416 555 ${String(id % 10000).padStart(4, "0")}${String(Math.floor(id / 10000))}`)!;
  const guests = new Set<number>();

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
      let lambda = gamma(rand, 0.9, 1 / 10); // orders a week while active: about one every 11 weeks, widely spread
      const ga = gamma(rand, 2.4, 1);
      let p = ga / (ga + gamma(rand, 1.6, 1)); // chance of stopping after each order: about three in five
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
      const tillRecord = rand() < 0.08;
      customers.push({ lambda, p: Math.min(0.95, p), till: rand() < 0.6, orders: 0, tillRecord, tillPhoneOnly: tillRecord && rand() < 0.3 });
    }
    const c = customers[id]!;
    c.orders += 1;
    const identified = o.channel === "online" ? rand() < 0.97 : rand() < (c.till ? 0.92 : 0.08);
    if (identified) assigned.push({ id: o.id, ref: o.channel === "pos" && c.tillRecord ? tillRef(id) : mainRef(id) });
    else if (o.channel === "online" && rand() < 0.7) {
      // A guest checkout: no account, but an email.
      assigned.push({ id: o.id, ref: guestRef(emailKey(id)) });
      guests.add(id);
    }
    // A second order tends to come sooner than later ones: a missed size, the other colour.
    const rate = c.orders === 1 ? c.lambda * 2 : c.lambda;
    if (rand() >= c.p) queue.push({ due: t + (-Math.log(rand() || 1e-12) / rate) * WEEK, id });
  }

  for (let i = 0; i < assigned.length; i += 5000) {
    await query(
      `update orders o set customer_ref = r.ref from jsonb_to_recordset($2::jsonb) as r(id uuid, ref text)
        where o.brand_id = $1 and o.id = r.id`,
      [brandId, JSON.stringify(assigned.slice(i, i + 5000))],
    );
  }
  // Each record's keys: the main record has the email and, for most, a phone.
  const records: IdentityRecord[] = [];
  const used = new Set(assigned.map((a) => a.ref));
  customers.forEach((c, id) => {
    const phone = c.tillPhoneOnly || id % 5 < 3 ? phoneKey(id) : null;
    if (used.has(mainRef(id))) records.push({ ref: mainRef(id), source: "shopify", emailKey: emailKey(id), phoneKey: phone });
    if (used.has(tillRef(id))) {
      records.push(
        c.tillPhoneOnly
          ? { ref: tillRef(id), source: "shopify", emailKey: identityKey(salt, "email", `customer${id}@exmaple.test`), phoneKey: phone }
          : { ref: tillRef(id), source: "shopify", emailKey: emailKey(id), phoneKey: null },
      );
    }
    if (guests.has(id)) records.push({ ref: guestRef(emailKey(id)), source: "guest", emailKey: emailKey(id), phoneKey: null });
  });
  await query(`delete from customer_identities where brand_id = $1`, [brandId]);
  await upsertIdentities(brandId, records);

  // Fresh statistics after the bulk writes, or the planner can pick a plan that takes hours.
  await query(`analyze orders, order_lines, variants`);
  const result = await refreshCustomerValues(brandId, now);
  return {
    history,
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
  console.log(`${out.history.orders} earlier orders from ${out.history.from?.toISOString().slice(0, 10)}.`);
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
