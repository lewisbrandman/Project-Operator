import { query, type Queryable } from "../db";
import { LISTS } from "../marketing/customers";
import { KEEP_DAYS, twoProportionP } from "../marketing/visits";
import { cached, recompute } from "../page-cache";

/**
 * What Operator added, tab by tab, each measured the same way every time:
 *
 * - Suppliers: what picking the cheaper supplier for a category saved, and
 *   what moving the rest would save. Cost is compared as a share of retail
 *   price, so a supplier making dearer styles is not counted as dearer.
 * - Marketing: customers who came back after a list, beyond the rate of the
 *   group held back from it.
 * - Merchandising: sales per visit with the personal order, beyond the
 *   shoppers held back on the region's order.
 * - Allocation: what the stock it moved sold at the store it went to.
 */
const DAY = 86_400_000;

export const WINDOWS = {
  supplierDays: 365,
  outreachDays: 182,
  /** A person counts as back if they order within this many days of the send. */
  outreachBackDays: 60,
  allocationDays: 84,
  /** Stock sent to a store counts as sold if it sells there within this many days of its last delivery. */
  allocationSellDays: 28,
} as const;

// ---------- Suppliers ----------

export type SupplierCost = { id: string; name: string; units: number; cost: number; retail: number; costShare: number; daysLate: number | null };
export type CategoryChoice = {
  category: string;
  suppliers: SupplierCost[];
  cheapest: SupplierCost;
  /** Saved on the cheapest supplier's units against the next cheapest. */
  saved: number;
  /** Saved if the other suppliers' units had gone to the cheapest. */
  available: number;
};

export async function supplierChoice(brandId: string, now = new Date(), db?: Queryable) {
  const rows = await query<{ category: string; id: string; name: string; units: number; cost: number; retail: number; late: number | null }>(
    `select coalesce(p.category, p.product_type, 'Other') as category, s.id, s.name,
            sum(l.quantity)::int as units, sum(l.quantity * l.unit_cost)::float8 as cost, sum(l.quantity * v.price)::float8 as retail,
            avg(po.received_at - po.expected_at) filter (where po.received_at is not null)::float8 as late
       from purchase_orders po
       join suppliers s on s.id = po.supplier_id
       join purchase_order_lines l on l.po_id = po.id
       join variants v on v.id = l.variant_id
       join products p on p.id = v.product_id
      where po.brand_id = $1 and po.placed_at >= $2::date and po.status <> 'cancelled' and v.price > 0
      group by 1, 2, 3`,
    [brandId, new Date(now.getTime() - WINDOWS.supplierDays * DAY)],
    db,
  );
  const byCategory = new Map<string, SupplierCost[]>();
  for (const r of rows) {
    const s: SupplierCost = { id: r.id, name: r.name, units: r.units, cost: r.cost, retail: r.retail, costShare: r.retail ? r.cost / r.retail : 0, daysLate: r.late };
    byCategory.set(r.category, [...(byCategory.get(r.category) ?? []), s]);
  }
  const categories: CategoryChoice[] = [];
  for (const [category, list] of byCategory) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.costShare - b.costShare);
    const cheapest = sorted[0]!;
    const next = sorted[1]!;
    const saved = cheapest.retail * (next.costShare - cheapest.costShare);
    const available = sorted.slice(1).reduce((a, s) => a + s.retail * (s.costShare - cheapest.costShare), 0);
    categories.push({ category, suppliers: sorted, cheapest, saved, available });
  }
  categories.sort((a, b) => b.saved + b.available - (a.saved + a.available));
  const compared = new Set(categories.map((c) => c.category));
  return {
    categories,
    saved: categories.reduce((a, c) => a + c.saved, 0),
    available: categories.reduce((a, c) => a + c.available, 0),
    /** Categories made by one supplier only, so nothing to compare. */
    single: [...byCategory.keys()].filter((c) => !compared.has(c)).sort(),
  };
}

// ---------- Marketing ----------

/** Records who was on a list when it was downloaded, and who was held back. Once per person per list in 30 days. */
export async function recordSends(brandId: string, list: string, members: { ref: string; heldBack: boolean }[], db?: Queryable) {
  if (!members.length) return 0;
  const rows = await query<{ n: number }>(
    `with m as (select * from jsonb_to_recordset($3::jsonb) as r(ref text, "heldBack" boolean)),
          ins as (
            insert into outreach_sends (brand_id, list_kind, person_ref, sent_on, held_back)
            select $1, $2, m.ref, current_date, m."heldBack" from m
             where not exists (select 1 from outreach_sends s where s.brand_id = $1 and s.list_kind = $2 and s.person_ref = m.ref
                                 and s.sent_on > current_date - 30)
            on conflict do nothing returning 1)
     select count(*)::int as n from ins`,
    [brandId, list, JSON.stringify(members)],
    db,
  );
  return rows[0]?.n ?? 0;
}

export type ListResult = {
  list: string;
  name: string;
  messaged: number;
  held: number;
  backMessaged: number;
  backHeld: number;
  /** People back beyond the held-back rate. */
  kept: number;
  /** Their spending beyond the held-back group's, per person, over the window. */
  extraSales: number;
  pValue: number | null;
};

export async function customersKept(brandId: string, now = new Date(), db?: Queryable) {
  const sendLists = Object.entries(LISTS).filter(([, l]) => l.kind === "send").map(([id]) => id);
  const rows = await query<{ list_kind: string; held_back: boolean; n: number; back: number; spent: number }>(
    `with s as (
       select list_kind, person_ref, sent_on, held_back from outreach_sends
        where brand_id = $1 and sent_on >= $2::date and sent_on <= $3::date and list_kind = any($4)),
     o as (
       select s.list_kind, s.person_ref, s.sent_on, s.held_back, count(distinct o.id) as orders, coalesce(sum(l.net_amount), 0) as spent
         from s left join orders o on o.brand_id = $1 and o.person_ref = s.person_ref and o.channel in ('online', 'pos')
                                  and o.cancelled_at is null and o.created_at >= s.sent_on and o.created_at < s.sent_on + $5::int
                 left join order_lines l on l.order_id = o.id
        group by 1, 2, 3, 4)
     select list_kind, held_back, count(*)::int as n, count(*) filter (where orders > 0)::int as back, sum(spent)::float8 as spent
       from o group by 1, 2`,
    [brandId, new Date(now.getTime() - WINDOWS.outreachDays * DAY), now, sendLists, WINDOWS.outreachBackDays],
    db,
  );
  const lists: ListResult[] = [];
  for (const id of sendLists) {
    const m = rows.find((r) => r.list_kind === id && !r.held_back);
    const h = rows.find((r) => r.list_kind === id && r.held_back);
    if (!m) continue;
    const heldRate = h?.n ? h.back / h.n : null;
    const heldSpend = h?.n ? h.spent / h.n : null;
    lists.push({
      list: id,
      name: LISTS[id as keyof typeof LISTS].name,
      messaged: m.n,
      held: h?.n ?? 0,
      backMessaged: m.back,
      backHeld: h?.back ?? 0,
      kept: heldRate === null ? 0 : m.back - m.n * heldRate,
      extraSales: heldSpend === null ? 0 : m.spent - m.n * heldSpend,
      pValue: h?.n ? twoProportionP(m.back, m.n, h.back, h.n) : null,
    });
  }
  return {
    lists,
    messaged: lists.reduce((a, l) => a + l.messaged, 0),
    kept: lists.reduce((a, l) => a + l.kept, 0),
    extraSales: lists.reduce((a, l) => a + l.extraSales, 0),
  };
}

// ---------- Merchandising ----------

export async function merchandisingGain(brandId: string, now = new Date(), db?: Queryable) {
  const rows = await query<{ arm: string; visits: number; purchases: number; revenue: number }>(
    `select arm, count(*)::int as visits, count(*) filter (where purchased)::int as purchases, coalesce(sum(revenue), 0)::float8 as revenue
       from shopper_visits where brand_id = $1 and started_at >= $2 and started_at <= $3 group by arm`,
    [brandId, new Date(now.getTime() - KEEP_DAYS * DAY), now],
    db,
  );
  const arm = (name: string) => rows.find((r) => r.arm === name) ?? { visits: 0, purchases: 0, revenue: 0 };
  const personal = arm("ruled");
  const held = arm("holdout");
  const heldPerVisit = held.visits ? held.revenue / held.visits : null;
  const rate = (a: { visits: number; purchases: number }) => (a.visits ? a.purchases / a.visits : 0);
  return {
    days: KEEP_DAYS,
    personal,
    held,
    extraSales: heldPerVisit === null ? 0 : personal.revenue - personal.visits * heldPerVisit,
    rateLift: held.visits && rate(held) ? rate(personal) / rate(held) - 1 : null,
    pValue: held.visits ? twoProportionP(personal.purchases, personal.visits, held.purchases, held.visits) : null,
  };
}

// ---------- Allocation ----------

export async function planningGain(brandId: string, now = new Date(), db?: Queryable) {
  const since = new Date(now.getTime() - WINDOWS.allocationDays * DAY);
  // Per store and size: everything sent in the window, against what sold there from the first delivery
  // until four weeks after the last. Sold units count up to the units sent.
  const rows = await query<{ runs: number; sent: number; sold: number; sales: number }>(
    `with l as (
       select al.variant_id, al.to_location_id, al.approved_qty as qty, coalesce(r.approved_at, r.created_at) as at, r.id as run_id
         from allocation_lines al join allocation_runs r on r.id = al.run_id
        where al.brand_id = $1 and r.status in ('approved', 'sent', 'partially_sent') and al.status = 'approved' and al.approved_qty > 0
          and coalesce(r.approved_at, r.created_at) >= $2 and coalesce(r.approved_at, r.created_at) <= $3),
     g as (
       select to_location_id, variant_id, sum(qty) as sent, min(at) as first_at, max(at) + make_interval(days => $4::int) as until
         from l group by 1, 2),
     s as (
       select o.location_id, ol.variant_id, o.created_at, ol.net_quantity as q, ol.net_amount as a
         from orders o join order_lines ol on ol.order_id = o.id
        where o.brand_id = $1 and o.channel = 'pos' and o.cancelled_at is null and o.created_at >= $2 and o.created_at < $3),
     per as (
       select g.sent, coalesce(sum(s.q), 0) as units, coalesce(sum(s.a), 0) as amount
         from g left join s on s.location_id = g.to_location_id and s.variant_id = g.variant_id
                           and s.created_at >= g.first_at and s.created_at < g.until
        group by g.to_location_id, g.variant_id, g.sent)
     select (select count(distinct run_id) from l)::int as runs, coalesce(sum(sent), 0)::int as sent,
            coalesce(sum(least(sent, units)), 0)::int as sold,
            coalesce(sum(case when units > 0 then least(sent, units) * amount / units else 0 end), 0)::float8 as sales
       from per`,
    [brandId, since, now, WINDOWS.allocationSellDays],
    db,
  );
  const r = rows[0] ?? { runs: 0, sent: 0, sold: 0, sales: 0 };
  return { days: WINDOWS.allocationDays, ...r, sellThrough: r.sent ? r.sold / r.sent : null };
}

// ---------- All four ----------

export async function valueAddedNow(brandId: string, now = new Date(), db?: Queryable) {
  const [suppliers, customers, merchandising, planning] = await Promise.all([
    supplierChoice(brandId, now, db),
    customersKept(brandId, now, db),
    merchandisingGain(brandId, now, db),
    planningGain(brandId, now, db),
  ]);
  return { at: now, suppliers, customers, merchandising, planning };
}
export type ValueAdded = Awaited<ReturnType<typeof valueAddedNow>>;

const version = () => new Date().toISOString().slice(0, 10);

/** The Hub's four numbers from the kept copy: worked out again each day, or after an hour. */
export function valueAdded(brandId: string, db?: Queryable): Promise<ValueAdded> {
  return cached(brandId, "value-added", () => valueAddedNow(brandId, new Date(), db), { version: version(), maxAgeMs: 3600_000, db });
}

export function warmValueAdded(brandId: string) {
  return recompute(brandId, "value-added", () => valueAddedNow(brandId), { version: version() });
}
