import { query, queryOne, type Queryable } from "@/lib/db";
import { type BgNbd, type GammaGamma } from "./ltv";
import { customerNumber, frontDoorCall, inHoldout, type ListId, LISTS, type ModelNotes, SEGMENTS, type Segment } from "./customers";

export type Model = { fittedAt: Date; asOf: Date; customers: number; bgnbd: BgNbd; gammaGamma: GammaGamma | null; notes: ModelNotes };

export async function loadModel(brandId: string, db?: Queryable): Promise<Model | null> {
  const row = await queryOne<{ fitted_at: Date; as_of: Date; customers: number; bgnbd: BgNbd; gamma_gamma: GammaGamma | null; notes: ModelNotes }>(
    `select fitted_at, as_of, customers, bgnbd, gamma_gamma, notes from ltv_models where brand_id = $1`,
    [brandId],
    db,
  );
  return row ? { fittedAt: row.fitted_at, asOf: row.as_of, customers: row.customers, bgnbd: row.bgnbd, gammaGamma: row.gamma_gamma, notes: row.notes } : null;
}

export type SegmentRow = { segment: Segment; customers: number; orders: number; spend: number; value: number; alive: number };

export async function segmentSummary(brandId: string, db?: Queryable) {
  const rows = await query<{ segment: Segment; customers: number; orders: string; spend: string; value: string; alive: string }>(
    `select segment, count(*)::int as customers, avg(orders) as orders, avg(spend) as spend, sum(value_52w) as value, avg(p_alive) as alive
       from customer_values where brand_id = $1 group by segment`,
    [brandId],
    db,
  );
  const by = new Map(rows.map((r) => [r.segment, r]));
  return SEGMENTS.map((segment): SegmentRow => {
    const r = by.get(segment);
    return { segment, customers: r?.customers ?? 0, orders: Number(r?.orders ?? 0), spend: Number(r?.spend ?? 0), value: Number(r?.value ?? 0), alive: Number(r?.alive ?? 0) };
  });
}

export async function customerTotals(brandId: string, db?: Queryable) {
  const row = await queryOne<{ customers: number; repeat: number; value: string; top_value: string; spend: string }>(
    `with ranked as (select value_52w, orders, spend, ntile(10) over (order by value_52w desc) as decile from customer_values where brand_id = $1)
     select count(*)::int as customers, count(*) filter (where orders > 1)::int as repeat, coalesce(sum(value_52w), 0) as value,
            coalesce(sum(value_52w) filter (where decile = 1), 0) as top_value, coalesce(sum(spend), 0) as spend
       from ranked`,
    [brandId],
    db,
  );
  return {
    customers: row?.customers ?? 0,
    repeat: row?.repeat ?? 0,
    value: Number(row?.value ?? 0),
    topValue: Number(row?.top_value ?? 0),
    spend: Number(row?.spend ?? 0),
  };
}

export const COHORT_AGES = [30, 60, 90, 180] as const;

export type CohortRow = {
  month: string;
  customers: number;
  /** Share with a second order within each age; null until every customer in the month is that old. */
  reordered: (number | null)[];
  spend90: number | null;
  value: number;
  holiday: boolean;
};

/** Customers by the month of their first order, compared at the same age. */
export async function cohorts(brandId: string, asOf: Date, db?: Queryable): Promise<CohortRow[]> {
  const rows = await query<Record<string, string | number | null> & { month: string; customers: number; month_end: Date }>(
    `select to_char(date_trunc('month', first_order_at), 'YYYY-MM') as month,
            max(first_order_at) as month_end, count(*)::int as customers,
            ${COHORT_AGES.map((d) => `avg((second_order_at is not null and second_order_at <= first_order_at + interval '${d} days')::int) as r${d}`).join(", ")},
            avg(spend_90d) as spend90, avg(value_52w) as value
       from customer_values where brand_id = $1
      group by 1 order by 1`,
    [brandId],
    db,
  );
  return rows.map((r) => {
    const ageOfYoungest = (asOf.getTime() - new Date(r.month_end).getTime()) / 86_400_000;
    const month = r.month;
    return {
      month,
      customers: r.customers,
      reordered: COHORT_AGES.map((d) => (ageOfYoungest >= d ? Number(r[`r${d}`]) : null)),
      spend90: ageOfYoungest >= 90 && r.spend90 !== null ? Number(r.spend90) : null,
      value: Number(r.value ?? 0),
      holiday: month.endsWith("-11") || month.endsWith("-12"),
    };
  });
}

export type FrontDoorRow = {
  family: string;
  title: string;
  imageUrl: string | null;
  color: string | null;
  category: string | null;
  firstBuyers: number;
  returned: number;
  expected: number;
  liftRaw: number | null;
  lift: number;
  vsBrand: number;
  discountedShare: number;
  storeShare: number;
  value: number | null;
  units: { firstFull: number; firstDeep: number; returning: number };
  call: ReturnType<typeof frontDoorCall>;
  sizesOnline: number;
  sizesTotal: number;
};

/** Each style family's front-door score, with a photo and its online size run for the stock check. */
export async function frontDoors(brandId: string, db?: Queryable): Promise<FrontDoorRow[]> {
  const rows = await query<{
    family: string; title: string; image_url: string | null; color: string | null; category: string | null; first_buyers: number; returned: number;
    expected: string; lift_raw: string | null; lift: string; vs_brand: string; discounted_share: string; store_share: string; value_52w: string | null;
    units_first_full: number; units_first_deep: number; units_returning: number; sizes_online: number; sizes_total: number;
  }>(
    `select s.*, p.image_url, p.category, v.color, coalesce(sz.online, 0)::int as sizes_online, coalesce(sz.total, 0)::int as sizes_total
       from style_retention s
       left join lateral (select id, image_url, category from products where id = any(s.product_ids) order by image_url is null, created_at_shopify desc nulls last limit 1) p on true
       left join lateral (select color from variants where product_id = p.id and color is not null limit 1) v on true
       left join lateral (
         select count(distinct x.size) filter (where x.available > 0) as online, count(distinct x.size) as total
           from (select va.size, coalesce(sum(il.available) filter (where loc.kind in ('warehouse', 'online')), 0) as available
                   from variants va
                   left join inventory_levels il on il.variant_id = va.id
                   left join locations loc on loc.id = il.location_id
                  where va.product_id = any(s.product_ids)
                  group by va.size) x) sz on true
      where s.brand_id = $1
      order by s.first_buyers >= 100 desc, s.lift desc`,
    [brandId],
    db,
  );
  return rows.map((r) => {
    const base = {
      first_buyers: r.first_buyers,
      lift: Number(r.lift),
      vs_brand: Number(r.vs_brand),
      discounted_share: Number(r.discounted_share),
      units_first_full: r.units_first_full,
      units_first_deep: r.units_first_deep,
      units_returning: r.units_returning,
    };
    return {
      family: r.family,
      title: r.title,
      imageUrl: r.image_url,
      color: r.color,
      category: r.category,
      firstBuyers: r.first_buyers,
      returned: r.returned,
      expected: Number(r.expected),
      liftRaw: r.lift_raw === null ? null : Number(r.lift_raw),
      lift: base.lift,
      vsBrand: base.vs_brand,
      discountedShare: base.discounted_share,
      storeShare: Number(r.store_share),
      value: r.value_52w === null ? null : Number(r.value_52w),
      units: { firstFull: r.units_first_full, firstDeep: r.units_first_deep, returning: r.units_returning },
      call: frontDoorCall(base),
      sizesOnline: r.sizes_online,
      sizesTotal: r.sizes_total,
    };
  });
}

export type ListMember = { ref: string; value: number; alive: number; holdout: boolean };

/** Who is on each list, and who is held out of it. */
export async function listMembers(brandId: string, list: ListId, db?: Queryable): Promise<ListMember[]> {
  const where: Record<ListId, string> = {
    second_order: `segment = 'second_order_due'`,
    // Valuable if still active: predicted value divided by the chance they are.
    win_back: `p_alive < 0.5 and value_52w / nullif(p_alive, 0) >= (select percentile_cont(0.7) within group (order by value_52w / nullif(p_alive, 0)) from customer_values where brand_id = $1)`,
    both_channels: `orders >= 2 and cardinality(channels) = 1
      and value_52w > (select percentile_cont(0.5) within group (order by value_52w) from customer_values where brand_id = $1)
      and first_region in (select distinct region_code from orders where brand_id = $1 and channel = 'pos' and region_code is not null)`,
  };
  const rows = await query<{ customer_ref: string; value_52w: string; p_alive: string }>(
    `select customer_ref, value_52w, p_alive from customer_values where brand_id = $1 and ${where[list]} order by value_52w desc`,
    [brandId],
    db,
  );
  return rows.map((r) => ({ ref: r.customer_ref, value: Number(r.value_52w), alive: Number(r.p_alive), holdout: inHoldout(list, r.customer_ref, LISTS[list].holdoutPct) }));
}

export async function listSummaries(brandId: string, db?: Queryable) {
  const ids = Object.keys(LISTS) as ListId[];
  const members = await Promise.all(ids.map((id) => listMembers(brandId, id, db)));
  return ids.map((id, i) => {
    const m = members[i]!;
    const held = m.filter((x) => x.holdout);
    return { id, ...LISTS[id], total: m.length, sending: m.length - held.length, held: held.length, value: m.reduce((s, x) => s + x.value, 0) };
  });
}

/** A list as CSV for an email tool: Shopify customer id, send or hold back, and the scores behind it. */
export function listCsv(members: ListMember[]) {
  const lines = [
    "shopify_customer_id,group,predicted_value_52w,chance_still_buying",
    ...members.map((m) => `${customerNumber(m.ref)},${m.holdout ? "hold_back" : "send"},${m.value.toFixed(2)},${m.alive.toFixed(3)}`),
  ];
  return `${lines.join("\n")}\n`;
}
