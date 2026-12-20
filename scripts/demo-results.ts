import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { inHoldout, LISTS, refreshCustomerValues } from "../src/lib/marketing/customers";

/**
 * A demo brand's record of what Operator's methods did, so the Hub has
 * results to show. All of it is made up, on the demo's own catalog and
 * customers:
 *
 * - Suppliers: three categories were also made by a second supplier over the
 *   last year, at a different cost and lateness.
 * - Outreach: weekly Second order lists and monthly Win back lists for half a
 *   year, each with its random held-back group. A small share of the people
 *   messaged who would not have come back did, with an order like their last.
 * - Allocation: a weekly replenishment for twelve weeks, sending each store
 *   about what it sold the week before.
 *
 *   npx tsx scripts/demo-results.ts            (the demo user's brand)
 *   npx tsx scripts/demo-results.ts --brand-id <uuid>
 */
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Second suppliers: who else made a category, at what cost against retail, and how late. */
const ALTERNATES = [
  { supplier: "Douro Jersey Works", category: "Tees", costShare: 0.355, lateness: 0.1, orders: 3 },
  { supplier: "Douro Jersey Works", category: "Polos", costShare: 0.348, lateness: 0.1, orders: 2 },
  { supplier: "Andes Pima Knitters", category: "Fleece", costShare: 0.292, lateness: 0.5, orders: 3 },
  { supplier: "Meghna Woven", category: "Outerwear", costShare: 0.362, lateness: 0.6, orders: 2 },
];

async function seedAlternateSuppliers(brandId: string, now: Date, rand: () => number) {
  await query(`delete from purchase_orders where brand_id = $1 and number like 'PO-ALT-%'`, [brandId]);
  let n = 0;
  for (const alt of ALTERNATES) {
    const supplier = await queryOne<{ id: string; lead_time_days: number }>(
      `select id, lead_time_days from suppliers where brand_id = $1 and name = $2`,
      [brandId, alt.supplier],
    );
    if (!supplier) continue;
    const variants = await query<{ id: string; product_id: string; color: string | null; price: number }>(
      `select v.id, v.product_id, v.color, v.price::float8 as price from variants v join products p on p.id = v.product_id
        where v.brand_id = $1 and p.category = $2 and not ('new' = any(p.tags)) and v.price > 0`,
      [brandId, alt.category],
    );
    const options = [...new Set(variants.map((v) => `${v.product_id}|${v.color ?? ""}`))];
    if (!options.length) continue;
    for (let k = 0; k < alt.orders; k++) {
      n += 1;
      const expected = new Date(now.getTime() - (330 - k * 100 - Math.floor(rand() * 30)) * DAY);
      const placed = new Date(expected.getTime() - supplier.lead_time_days * DAY);
      const late = rand() < alt.lateness;
      const delay = late ? 7 + Math.floor(rand() * 16) : Math.floor(rand() * 4) - 1;
      const received = new Date(expected.getTime() + delay * DAY);
      const po = await queryOne<{ id: string }>(
        `insert into purchase_orders (brand_id, supplier_id, number, status, season, placed_at, ex_factory_date, expected_at, shipped_at, received_at, notes, created_at)
         values ($1, $2, $3, 'received', $4, $5, $6, $7, $8, $9, 'Second source (demo)', $10) returning id`,
        [brandId, supplier.id, `PO-ALT-${String(n).padStart(3, "0")}`, expected.getUTCMonth() >= 7 || expected.getUTCMonth() === 0 ? "FW" : "SS",
          iso(placed), iso(new Date(expected.getTime() - 21 * DAY)), iso(expected), iso(new Date(expected.getTime() - 21 * DAY + delay * DAY)), iso(received), placed],
      );
      const option = options[Math.floor(rand() * options.length)]!;
      const sizes = variants.filter((v) => `${v.product_id}|${v.color ?? ""}` === option);
      for (const v of sizes) {
        const qty = 40 + Math.floor(rand() * 80);
        await query(
          `insert into purchase_order_lines (brand_id, po_id, variant_id, quantity, received_qty, unit_cost) values ($1, $2, $3, $4, $4, $5)`,
          [brandId, po!.id, v.id, qty, Math.round(v.price * alt.costShare * 100) / 100],
        );
      }
    }
  }
  return n;
}

/** People who reached a list's moment each week, the list sent with its held-back group, and a lift among those messaged. */
async function seedOutreach(brandId: string, now: Date, rand: () => number) {
  await query(`delete from outreach_sends where brand_id = $1`, [brandId]);
  await query(`delete from orders where brand_id = $1 and shopify_id like 'demo-outreach/%'`, [brandId]);
  const people = await query<{ person: string; orders: number; first_at: Date; second_at: Date | null; dates: Date[] }>(
    `select person_ref as person, count(*)::int as orders, min(created_at) as first_at,
            (array_agg(created_at order by created_at))[2] as second_at, array_agg(created_at order by created_at) as dates
       from orders where brand_id = $1 and person_ref is not null and channel in ('online', 'pos') and cancelled_at is null
      group by person_ref`,
    [brandId],
  );
  const sends: { list_kind: string; person_ref: string; sent_on: string; held_back: boolean }[] = [];
  const lifted: { person: string; at: Date }[] = [];
  const BACK = 60 * DAY;
  const ordersBetween = (dates: number[], from: number, to: number) => dates.some((d) => d >= from && d < to);
  const timed = people.map((p) => ({ person: p.person, dates: p.dates.map((d) => new Date(d).getTime()) }));
  const lift = { second_order: 0.07, win_back: 0.05 } as const;

  for (let w = 26; w >= 1; w--) {
    const sent = now.getTime() - w * 7 * DAY;
    const monthly = w % 4 === 0;
    for (const p of timed) {
      const before = p.dates.filter((d) => d < sent);
      let list: "second_order" | "win_back" | null = null;
      // Second order: one order so far, placed 35 to 42 days before.
      if (before.length === 1 && sent - before[0]! >= 35 * DAY && sent - before[0]! < 42 * DAY) list = "second_order";
      // Win back, monthly: two or more orders, the last 150 to 180 days before.
      else if (monthly && before.length >= 2 && sent - before[before.length - 1]! >= 150 * DAY && sent - before[before.length - 1]! < 180 * DAY) list = "win_back";
      if (!list) continue;
      const held = inHoldout(list, p.person, LISTS[list].holdoutPct);
      sends.push({ list_kind: list, person_ref: p.person, sent_on: iso(new Date(sent)), held_back: held });
      if (held || ordersBetween(p.dates, sent, sent + BACK)) continue;
      if (rand() < lift[list]) {
        const at = sent + (3 + Math.floor(rand() * 38)) * DAY + Math.floor(rand() * 10 * 3600_000) + 14 * 3600_000;
        if (at < now.getTime()) lifted.push({ person: p.person, at: new Date(at) });
      }
    }
  }
  for (let i = 0; i < sends.length; i += 5000) {
    await query(
      `insert into outreach_sends (brand_id, list_kind, person_ref, sent_on, held_back)
       select $1, r.list_kind, r.person_ref, r.sent_on, r.held_back
         from jsonb_to_recordset($2::jsonb) as r(list_kind text, person_ref text, sent_on date, held_back boolean)
       on conflict do nothing`,
      [brandId, JSON.stringify(sends.slice(i, i + 5000))],
    );
  }
  // Each lifted person orders again online, a basket like their last order.
  let k = 0;
  for (let i = 0; i < lifted.length; i += 2000) {
    const batch = lifted.slice(i, i + 2000).map((l) => ({ id: crypto.randomUUID(), person: l.person, at: l.at.toISOString(), shopify_id: `demo-outreach/${++k}` }));
    await query(
      `with b as (select * from jsonb_to_recordset($2::jsonb) as r(id uuid, person text, at timestamptz, shopify_id text)),
            last as (
              select distinct on (b.id) b.id, b.at, b.shopify_id, o.id as template, o.customer_ref, o.region_code
                from b join orders o on o.brand_id = $1 and o.person_ref = b.person and o.created_at < b.at and o.channel in ('online', 'pos')
               order by b.id, o.created_at desc),
            ins as (
              insert into orders (id, brand_id, shopify_id, channel, location_id, created_at, region_code, customer_ref)
              select id, $1, shopify_id, 'online', null, at, region_code, customer_ref from last returning id)
       insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount)
       select $1, last.id, l.variant_id, l.quantity, l.net_quantity, l.net_amount
         from last join order_lines l on l.order_id = last.template`,
      [brandId, JSON.stringify(batch)],
    );
  }
  return { sends: sends.length, lifted: lifted.length };
}

/** Twelve weekly replenishments: each store sent about what it sold the week before. */
async function seedReplenishments(brandId: string, now: Date, rand: () => number) {
  await query(`delete from allocation_runs where brand_id = $1 and params->>'demo' = 'history'`, [brandId]);
  const warehouse = await queryOne<{ id: string }>(`select id from locations where brand_id = $1 and kind = 'warehouse' limit 1`, [brandId]);
  if (!warehouse) return 0;
  let made = 0;
  for (let w = 12; w >= 1; w--) {
    const at = new Date(now.getTime() - w * 7 * DAY);
    at.setUTCHours(15, 0, 0, 0);
    const sold = await query<{ location_id: string; variant_id: string; units: number }>(
      `select o.location_id, l.variant_id, sum(l.net_quantity)::int as units
         from orders o join order_lines l on l.order_id = o.id
        where o.brand_id = $1 and o.channel = 'pos' and o.cancelled_at is null and o.created_at >= $2 and o.created_at < $3
        group by 1, 2 having sum(l.net_quantity) > 0`,
      [brandId, new Date(at.getTime() - 7 * DAY), at],
    );
    if (!sold.length) continue;
    const lines = sold.map((s) => ({ ...s, qty: Math.max(1, Math.round(s.units * (0.85 + rand() * 0.45))) }));
    const units = lines.reduce((a, l) => a + l.qty, 0);
    const run = await queryOne<{ id: string }>(
      `insert into allocation_runs (brand_id, kind, status, created_at, approved_at, params, summary)
       values ($1, 'replenishment', 'sent', $2, $2, '{"demo": "history"}', $3) returning id`,
      [brandId, at, JSON.stringify({ stores: new Set(lines.map((l) => l.location_id)).size, lines: lines.length, units, unitsShort: 0 })],
    );
    await query(
      `insert into allocation_lines (run_id, brand_id, variant_id, from_location_id, to_location_id, proposed_qty, approved_qty, status, reason, updated_at)
       select $1, $2, r.variant_id, $3, r.location_id, r.qty, r.qty, 'approved', 'Replaces what sold last week', $4
         from jsonb_to_recordset($5::jsonb) as r(variant_id uuid, location_id uuid, qty int)`,
      [run!.id, brandId, warehouse.id, at, JSON.stringify(lines)],
    );
    made += 1;
  }
  return made;
}

export async function seedDemoResults(brandId: string, now = new Date()) {
  const rand = rng(20261220);
  const alternates = await seedAlternateSuppliers(brandId, now, rand);
  const outreach = await seedOutreach(brandId, now, rand);
  const runs = await seedReplenishments(brandId, now, rand);
  // The lifted orders are second orders: scores read them.
  if (outreach.lifted) await refreshCustomerValues(brandId, now);
  await query(`analyze outreach_sends, allocation_runs, allocation_lines, purchase_orders, purchase_order_lines, orders, order_lines`);
  return { alternates, ...outreach, runs };
}

async function main() {
  const idArg = process.argv.indexOf("--brand-id");
  const brandId =
    idArg > 0
      ? process.argv[idArg + 1]!
      : (await queryOne<{ id: string }>(`select id from brands where is_demo order by created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand");
  const asOf = await queryOne<{ demo_as_of: Date | null }>(`select demo_as_of from brands where id = $1`, [brandId]);
  const result = await seedDemoResults(brandId, asOf?.demo_as_of ? new Date(asOf.demo_as_of) : new Date());
  console.log(
    `Results for the demo: ${result.alternates} second-source orders, ${result.sends} list sends (${result.lifted} came back because of them), ${result.runs} weekly replenishments.`,
  );
}

if (process.argv[1]?.endsWith("demo-results.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(closePool);
}
