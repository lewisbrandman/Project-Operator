import { query, queryOne, type Queryable } from "@/lib/db";
import { cached } from "@/lib/page-cache";
import { peopleStats } from "./identity";

/*
 * The customer-base audit (Fader, Hardie and Ross, 2022): five views of who
 * buys and how their value is spread, read from each order's date, amount and
 * Shopify customer id. Store and online orders only; wholesale and cancelled
 * orders are left out, and amounts are net of discounts and refunds. Every
 * threshold in the outreach and site rules is read off these views.
 */

const DAY = 86_400_000;
const WEEK = 7 * DAY;

const RETAIL = `o.brand_id = $1 and o.cancelled_at is null and o.channel in ('online', 'pos')`;

export type Period = { from: Date; to: Date };
export type AuditPeriods = { weeks: number; current: Period; previous: Period; priorWeeks: number };

/** The first and last retail order on file. */
export async function auditSpan(brandId: string, db?: Queryable) {
  const row = await queryOne<{ first: Date | null; last: Date | null }>(
    `select min(o.created_at) as first, max(o.created_at) as last from orders o where ${RETAIL}`,
    [brandId],
    db,
  );
  return { first: row?.first ? new Date(row.first) : null, last: row?.last ? new Date(row.last) : null };
}

/**
 * This year against last: the last 52 weeks and the 52 before. With less
 * than two years on file, the two halves of what there is, in whole
 * quarters. priorWeeks is how much history sits before the earlier period,
 * which is what tells a returning customer from a new one there.
 */
export function auditPeriods(now: Date, first: Date | null): AuditPeriods | null {
  if (!first) return null;
  const history = (now.getTime() - first.getTime()) / WEEK;
  const weeks = history >= 104 ? 52 : Math.floor(history / 2 / 13) * 13;
  if (weeks < 13) return null;
  const end = now.getTime();
  const current = { from: new Date(end - weeks * WEEK), to: new Date(end) };
  const previous = { from: new Date(end - 2 * weeks * WEEK), to: current.from };
  return { weeks, current, previous, priorWeeks: Math.max(0, Math.floor((previous.from.getTime() - first.getTime()) / WEEK)) };
}

export type DecileRow = { decile: number; customers: number; revenue: number; share: number; avgSpend: number; avgOrders: number };

/** One period: customers ranked by what they spent, in tenths, and how unevenly revenue falls across them. */
export async function valueByDecile(brandId: string, period: Period, db?: Queryable) {
  const rows = await query<{ decile: number; customers: number; revenue: number; orders: number; one_order: number }>(
    `with c as (
       select o.person_ref, sum(l.net_amount) as spend, count(distinct o.id) as orders
         from orders o join order_lines l on l.order_id = o.id
        where ${RETAIL} and o.person_ref is not null and o.created_at >= $2 and o.created_at < $3
        group by o.person_ref
       having sum(l.net_amount) > 0),
     d as (select spend, orders, ntile(10) over (order by spend desc, person_ref) as decile from c)
     select decile, count(*)::int as customers, sum(spend)::float8 as revenue, avg(orders)::float8 as orders,
            count(*) filter (where orders = 1)::int as one_order
       from d group by decile order by decile`,
    [brandId, period.from, period.to],
    db,
  );
  const unidentified = await queryOne<{ revenue: number | null }>(
    `select sum(l.net_amount)::float8 as revenue from orders o join order_lines l on l.order_id = o.id
      where ${RETAIL} and o.person_ref is null and o.created_at >= $2 and o.created_at < $3`,
    [brandId, period.from, period.to],
    db,
  );
  const revenue = rows.reduce((s, r) => s + r.revenue, 0);
  const customers = rows.reduce((s, r) => s + r.customers, 0);
  const deciles: DecileRow[] = rows.map((r) => ({
    decile: r.decile,
    customers: r.customers,
    revenue: r.revenue,
    share: revenue ? r.revenue / revenue : 0,
    avgSpend: r.customers ? r.revenue / r.customers : 0,
    avgOrders: r.orders,
  }));
  const shareOf = (from: number, to: number) => deciles.filter((d) => d.decile >= from && d.decile <= to).reduce((s, d) => s + d.share, 0);
  return {
    deciles,
    customers,
    revenue,
    unidentified: unidentified?.revenue ?? 0,
    oneOrderShare: customers ? rows.reduce((s, r) => s + r.one_order, 0) / customers : 0,
    top10: shareOf(1, 1),
    top20: shareOf(1, 2),
    bottom50: shareOf(6, 10),
  };
}

export type Group = { customers: number; orders: number; revenue: number };
export type PeriodSplit = { new: Group; existing: Group; unidentified: number };

/**
 * Two periods side by side: did sales move because of new customers or
 * returning ones? A customer is new in a period when their first order on
 * file falls inside it. Revenue is customers × orders each × spend per order.
 */
export async function newVsExisting(brandId: string, periods: AuditPeriods, db?: Queryable) {
  const split = async (p: Period): Promise<PeriodSplit> => {
    const rows = await query<{ is_new: boolean; customers: number; orders: number; revenue: number }>(
      `with firsts as (
         select o.person_ref, min(o.created_at) as first_at from orders o
          where ${RETAIL} and o.person_ref is not null group by o.person_ref),
       per as (
         select o.person_ref, f.first_at >= $2 as is_new, count(distinct o.id) as orders, sum(l.net_amount) as revenue
           from orders o join order_lines l on l.order_id = o.id join firsts f on f.person_ref = o.person_ref
          where ${RETAIL} and o.created_at >= $2 and o.created_at < $3
          group by o.person_ref, f.first_at)
       select is_new, count(*)::int as customers, sum(orders)::int as orders, sum(revenue)::float8 as revenue from per group by is_new`,
      [brandId, p.from, p.to],
      db,
    );
    const none = await queryOne<{ revenue: number | null }>(
      `select sum(l.net_amount)::float8 as revenue from orders o join order_lines l on l.order_id = o.id
        where ${RETAIL} and o.person_ref is null and o.created_at >= $2 and o.created_at < $3`,
      [brandId, p.from, p.to],
      db,
    );
    const pick = (isNew: boolean): Group => {
      const r = rows.find((x) => x.is_new === isNew);
      return { customers: r?.customers ?? 0, orders: r?.orders ?? 0, revenue: r?.revenue ?? 0 };
    };
    return { new: pick(true), existing: pick(false), unidentified: none?.revenue ?? 0 };
  };
  const [current, previous] = [await split(periods.current), await split(periods.previous)];
  return { current, previous };
}

/** Whole numbers of days, weekly, out to the horizon. */
const curveDays = (horizon: number) => Array.from({ length: Math.floor(horizon / 7) + 1 }, (_, i) => i * 7);

/**
 * One cohort over time: of customers whose first order is at least a year
 * old (half a year, or 90 days, while the history is shorter), the share who
 * have placed a second order by each day after the first. A second order on
 * the same day as the first counts as the same visit.
 */
export async function secondOrderCurve(brandId: string, now: Date, db?: Queryable) {
  for (const horizon of [365, 180, 90]) {
    const rows = await query<{ gap: number | null }>(
      `select extract(epoch from second_order_at - first_order_at)::float8 / 86400 as gap
         from customer_values where brand_id = $1 and first_order_at <= $2::timestamptz - make_interval(days => $3::int)`,
      [brandId, now, horizon],
      db,
    );
    if (rows.length < 200 && horizon > 90) continue;
    const gaps = rows.map((r) => r.gap).filter((g): g is number => g !== null && g <= horizon).sort((p, q) => p - q);
    const n = rows.length;
    const at = (q: number) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))]! : null);
    let k = 0;
    const points = curveDays(horizon).map((day) => {
      while (k < gaps.length && gaps[k]! <= day) k++;
      return { day, share: n ? k / n : 0 };
    });
    return {
      horizon,
      customers: n,
      reordered: gaps.length,
      share: n ? gaps.length / n : 0,
      median: at(0.5),
      p25: at(0.25),
      p75: at(0.75),
      p90: at(0.9),
      points,
    };
  }
  return null;
}

export const AUDIT_COHORT_AGES = [30, 90, 180, 365] as const;

export type QuarterCohort = { quarter: string; start: Date; customers: number; reordered: (number | null)[]; spend90: number | null; value: number; holiday: boolean };

/**
 * Cohorts compared at the same age, by the quarter of their first order. The
 * first six months on file are left out: their "first" orders include
 * customers who had bought before the history begins.
 */
export async function quarterCohorts(brandId: string, now: Date, first: Date | null, db?: Queryable): Promise<QuarterCohort[]> {
  if (!first) return [];
  const rows = await query<Record<string, number | null> & { quarter: Date; customers: number; youngest: Date; spend90: number | null; value: number; holiday: number }>(
    `select date_trunc('quarter', first_order_at) as quarter, count(*)::int as customers, max(first_order_at) as youngest,
            ${AUDIT_COHORT_AGES.map((d) => `avg((second_order_at is not null and second_order_at <= first_order_at + interval '${d} days')::int)::float8 as r${d}`).join(", ")},
            avg(spend_90d)::float8 as spend90, avg(value_52w)::float8 as value,
            avg((extract(month from first_order_at) in (11, 12))::int)::float8 as holiday
       from customer_values
      where brand_id = $1 and first_order_at >= date_trunc('quarter', $2::timestamptz + interval '26 weeks' + interval '3 months' - interval '1 microsecond')
      group by 1 order by 1`,
    [brandId, first],
    db,
  );
  return rows.map((r) => {
    const age = (now.getTime() - new Date(r.youngest).getTime()) / DAY;
    const start = new Date(r.quarter);
    return {
      quarter: `Q${Math.floor(start.getUTCMonth() / 3) + 1} ${start.getUTCFullYear()}`,
      start,
      customers: r.customers,
      reordered: AUDIT_COHORT_AGES.map((d) => (age >= d ? Number(r[`r${d}`]) : null)),
      spend90: age >= 90 && r.spend90 !== null ? Number(r.spend90) : null,
      value: Number(r.value ?? 0),
      holiday: r.holiday >= 0.5,
    };
  });
}

const monthName = (d: Date, year = true) => d.toLocaleDateString("en-US", { month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

/** Calendar half-year that holds a date. */
const halfOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() < 6 ? 0 : 6, 1));

/**
 * The whole base over time: each month's revenue split by when its customers
 * first bought, in half-years, with everything before the window as one band
 * and sales with no customer record on top. Full months only.
 */
export async function revenueByCohort(brandId: string, now: Date, first: Date | null, months = 24, db?: Queryable) {
  if (!first) return null;
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const firstFull = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + (first.getUTCDate() > 1 ? 1 : 0), 1));
  // Start on a half-year, so every band but the first is a whole half-year of first orders.
  const earliest = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months, 1));
  let start = halfOf(earliest).getTime() === earliest.getTime() ? earliest : new Date(Date.UTC(halfOf(earliest).getUTCFullYear(), halfOf(earliest).getUTCMonth() + 6, 1));
  if (start < firstFull) start = firstFull;
  if (start >= end) return null;
  const rows = await query<{ month: Date; cohort: Date | null; revenue: number }>(
    `with firsts as (
       select o.person_ref, date_trunc('month', min(o.created_at)) as cohort from orders o
        where ${RETAIL} and o.person_ref is not null group by o.person_ref)
     select date_trunc('month', o.created_at) as month, f.cohort, sum(l.net_amount)::float8 as revenue
       from orders o join order_lines l on l.order_id = o.id left join firsts f on f.person_ref = o.person_ref
      where ${RETAIL} and o.created_at >= $2 and o.created_at < $3
      group by 1, 2`,
    [brandId, start, end],
    db,
  );
  // Bands: before the first whole half-year in the window, then each half-year.
  const firstHalf = halfOf(start).getTime() === start.getTime() ? start : new Date(Date.UTC(halfOf(start).getUTCFullYear(), halfOf(start).getUTCMonth() + 6, 1));
  const halves: Date[] = [];
  for (let h = firstHalf; h < end; h = new Date(Date.UTC(h.getUTCFullYear(), h.getUTCMonth() + 6, 1))) halves.push(h);
  const bands = [
    `First order before ${monthName(firstHalf)}`,
    ...halves.map((h) => {
      const last = new Date(Date.UTC(h.getUTCFullYear(), h.getUTCMonth() + 5, 1));
      return `${monthName(h, false)}–${monthName(last)}`;
    }),
    "No customer record",
  ];
  const bandOf = (cohort: Date | null) => {
    if (!cohort) return bands.length - 1;
    const t = new Date(cohort).getTime();
    let i = 0;
    for (let k = 0; k < halves.length; k++) if (t >= halves[k]!.getTime()) i = k + 1;
    return i;
  };
  const byMonth = new Map<number, number[]>();
  for (let m = start; m < end; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1))) byMonth.set(m.getTime(), bands.map(() => 0));
  for (const r of rows) {
    const values = byMonth.get(new Date(r.month).getTime());
    if (values) values[bandOf(r.cohort)]! += r.revenue;
  }
  return {
    bands,
    months: [...byMonth.entries()].map(([t, values]) => ({ month: new Date(t), values: values.map((v) => Math.round(v)) })),
  };
}

/** Everything the Customer base view shows, worked out at one moment. */
export async function customerBaseNow(brandId: string, now = new Date(), db?: Queryable) {
  const span = await auditSpan(brandId, db);
  const periods = auditPeriods(now, span.first);
  if (!periods) return { now, periods: null } as const;
  const [deciles, split, curve, cohorts, layers, people] = await Promise.all([
    valueByDecile(brandId, periods.current, db),
    newVsExisting(brandId, periods, db),
    secondOrderCurve(brandId, now, db),
    quarterCohorts(brandId, now, span.first, db),
    revenueByCohort(brandId, now, span.first, undefined, db),
    peopleStats(brandId, db),
  ]);
  return { now, periods, deciles, split, curve, cohorts, layers, people } as const;
}

export type CustomerBase = Awaited<ReturnType<typeof customerBaseNow>>;

/** The Customer base view from the kept copy: worked out again each day, or after six hours. */
export async function customerBase(brandId: string, db?: Queryable): Promise<CustomerBase> {
  const now = new Date();
  return cached(brandId, "customer-base", () => customerBaseNow(brandId, new Date(), db), {
    version: now.toISOString().slice(0, 10),
    maxAgeMs: 6 * 3600_000,
    db,
  });
}
