import { query, type Queryable } from "../db";
import { cached, recompute } from "../page-cache";
import { categoryMoney, loadFinancePolicy } from "../finance/queries";
import {
  CHANNELS,
  DRIVER,
  DRIVERS,
  mergeAssumptions,
  ordered,
  type Assumptions,
  type Channel,
  type DriverId,
  type ForecastInput,
  type Measured,
  type Receipt,
  type SeasonCheck,
} from "./model";
import { fromSeasons, pastSeasons, type Season, type SeasonValue } from "./seasons";

const WEEK = 7 * 86_400_000;
/** The weeks behind each measure. */
const GROWTH_WEEKS = 13;
const SPREAD_WEEKS = 26;
const RUN_RATE_WEEKS = 8;
/** Weeks read for past seasons: three years, so each of the last few seasons has its year before. */
const SEASON_WEEKS = 160;
/** Past seasons looked at, at most. */
const SEASONS = 4;
/** About one in ten outcomes falls outside worst and best: 1.28 standard deviations. */
const Z = 1.28;

const sd = (xs: number[]) => {
  if (xs.length < 3) return null;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1));
};
const round = (v: number, step: number) => Math.round(v / step) * step;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Worst and best around a measured value, from how much it has moved: at least `min`, at most `max` either side. */
function around(id: DriverId, value: number | null, moves: number[], fallback: number, min: number, max: number, basis: string, fallbackBasis: string): Measured {
  const def = DRIVER[id];
  if (value === null) return { value: null, worst: 0, base: 0, best: 0, basis: "Not measured yet" };
  const s = sd(moves);
  const spread = s === null ? fallback : clamp(Z * s, min, max);
  const step = def.unit === "pct2" ? 0.0001 : def.unit === "days" ? 1 : 0.005;
  const up = round(value + spread, step);
  const down = round(value - spread, step);
  return {
    value,
    ...ordered(def, def.higherIsBetter ? { worst: down, base: value, best: up } : { worst: up, base: value, best: down }),
    basis: s === null ? fallbackBasis : basis,
  };
}

type WeekRow = { k: number; channel: Channel; sales: number; cogs: number; full: number };

/** Everything the forecast needs, measured from each tab's own data. */
export async function loadForecastInput(brandId: string, now = new Date(), db?: Queryable): Promise<ForecastInput> {
  const policy = await loadFinancePolicy(brandId, db);
  const H = policy.horizonWeeks;
  const lookback = Math.max(52 + SPREAD_WEEKS + 4, SEASON_WEEKS);

  const [weekRows, firstOrder, categories, receipts, returning, repeat, instock, conversion, late, stockWeeks, cohortMonths] = await Promise.all([
    query<{ k: number; channel: Channel; sales: string; cogs: string; full: string; this_week: Date }>(
      `with w as (select date_trunc('week', $2::timestamptz) as this_week)
       select round(extract(epoch from date_trunc('week', o.created_at) - w.this_week) / 604800)::int as k, o.channel,
              sum(ol.net_amount)::text as sales, sum(ol.net_quantity * coalesce(v.unit_cost, 0))::text as cogs,
              sum(ol.quantity * coalesce(v.price, 0))::text as full, w.this_week
         from orders o cross join w
         join order_lines ol on ol.order_id = o.id
         left join variants v on v.id = ol.variant_id
        where o.brand_id = $1 and o.cancelled_at is null and o.channel in ('pos', 'online', 'wholesale')
          and o.created_at >= w.this_week - make_interval(weeks => $3::int) and o.created_at < w.this_week
        group by 1, 2, w.this_week`,
      [brandId, now, lookback],
      db,
    ),
    query<{ first: Date | null; this_week: Date }>(
      `select min(created_at) as first, date_trunc('week', $2::timestamptz) as this_week
         from orders where brand_id = $1 and cancelled_at is null`,
      [brandId, now],
      db,
    ),
    categoryMoney(brandId, policy, db),
    query<{ category: string; expected_at: Date | null; cost: string }>(
      `select coalesce(pr.category, 'Uncategorised') as category, p.expected_at, sum((l.quantity - l.received_qty) * l.unit_cost)::text as cost
         from purchase_order_lines l
         join purchase_orders p on p.id = l.po_id
         join variants v on v.id = l.variant_id
         join products pr on pr.id = v.product_id
        where p.brand_id = $1 and p.status in ('placed', 'in_production', 'shipped') and l.quantity > l.received_qty
        group by 1, 2`,
      [brandId],
      db,
    ),
    // Store and online sales in the last 13 weeks from customers on their second order or later.
    query<{ all_sales: string | null; returning: string | null }>(
      `select sum(ol.net_amount)::text as all_sales,
              sum(ol.net_amount) filter (where cv.first_order_at < date_trunc('day', o.created_at))::text as returning
         from orders o
         join order_lines ol on ol.order_id = o.id
         left join customer_values cv on cv.brand_id = o.brand_id and cv.customer_ref = o.person_ref
        where o.brand_id = $1 and o.cancelled_at is null and o.channel in ('pos', 'online')
          and o.created_at >= date_trunc('week', $2::timestamptz) - make_interval(weeks => $3::int)
          and o.created_at < date_trunc('week', $2::timestamptz)`,
      [brandId, now, GROWTH_WEEKS],
      db,
    ),
    // Back within a year, by the quarter customers first bought, for quarters at least a year old.
    query<{ quarter: Date; customers: number; back: number }>(
      `select date_trunc('quarter', first_order_at) as quarter, count(*)::int as customers,
              avg((second_order_at is not null and second_order_at <= first_order_at + interval '365 days')::int)::float8 as back
         from customer_values
        where brand_id = $1 and first_order_at <= $2::timestamptz - interval '365 days'
        group by 1 having count(*) >= 50 order by 1`,
      [brandId, now],
      db,
    ),
    query<{ week: Date | null; share: number | null; pairs: number }>(
      `select null::date as week, avg((il.available > 0)::int)::float8 as share, count(*)::int as pairs
         from inventory_levels il join locations l on l.id = il.location_id
        where il.brand_id = $1 and l.kind = 'store'
       union all
       select s.week_start, avg((s.on_hand > 0)::int)::float8, count(*)::int
         from inventory_snapshots s join locations l on l.id = s.location_id
        where s.brand_id = $1 and l.kind = 'store' and s.week_start >= ($2::timestamptz - make_interval(weeks => $3::int))::date
        group by s.week_start`,
      [brandId, now, SEASON_WEEKS],
      db,
    ),
    query<{ week: Date; views: number; purchases: number }>(
      `select date_trunc('week', hour) as week, sum(views)::int as views, sum(purchases)::int as purchases
         from engagement_buckets
        where brand_id = $1 and hour >= $2::timestamptz - make_interval(weeks => $3::int) and hour < $2::timestamptz
        group by 1 order by 1`,
      [brandId, now, SEASON_WEEKS],
      db,
    ),
    query<{ late: number; expected_at: Date; received_at: Date }>(
      `select greatest(0, received_at - expected_at)::int as late, expected_at::timestamptz as expected_at, received_at::timestamptz as received_at
         from purchase_orders
        where brand_id = $1 and status = 'received' and received_at is not null and expected_at is not null
          and received_at > ($2::timestamptz - make_interval(weeks => $3::int))::date`,
      [brandId, now, SEASON_WEEKS],
      db,
    ),
    query<{ week: Date; cost: string; complete: boolean }>(
      `with holding as (select count(distinct location_id) as n from inventory_levels where brand_id = $1 and available > 0)
       select s.week_start::timestamptz as week, sum(greatest(s.on_hand, 0) * coalesce(v.unit_cost, 0))::text as cost,
              count(distinct s.location_id) >= (select n from holding) as complete
         from inventory_snapshots s join variants v on v.id = s.variant_id
        where s.brand_id = $1 and s.week_start >= ($2::timestamptz - make_interval(weeks => $3::int))::date
        group by s.week_start`,
      [brandId, now, SPREAD_WEEKS + 1],
      db,
    ),
    // Back within a year, by the month customers first bought: summed into seasons below.
    query<{ month: Date; customers: number; back: number }>(
      `select date_trunc('month', first_order_at) as month, count(*)::int as customers,
              sum((second_order_at is not null and second_order_at <= first_order_at + interval '365 days')::int)::int as back
         from customer_values
        where brand_id = $1 and first_order_at <= $2::timestamptz - interval '365 days'
        group by 1 order by 1`,
      [brandId, now],
      db,
    ),
  ]);

  const thisWeek = firstOrder[0]!.this_week;
  const weekStart = (k: number) => new Date(thisWeek.getTime() + k * WEEK).toISOString().slice(0, 10);
  const rows: WeekRow[] = weekRows.map((r) => ({ k: r.k, channel: r.channel, sales: Number(r.sales), cogs: Number(r.cogs), full: Number(r.full) }));
  const cell = new Map(rows.map((r) => [`${r.channel}|${r.k}`, r]));
  const at = (c: Channel, k: number) => cell.get(`${c}|${k}`);
  const sales = (c: Channel, k: number) => at(c, k)?.sales ?? 0;
  const sum = (c: Channel, from: number, to: number) => {
    let s = 0;
    for (let k = from; k <= to; k++) s += sales(c, k);
    return s;
  };
  const first = firstOrder[0]!.first;
  const weeksOfHistory = first ? (thisWeek.getTime() - first.getTime()) / WEEK : 0;

  // Trading: growth on the same weeks last year, and how much 4-week growth has swung.
  const method = {} as Record<Channel, "last_year" | "run_rate">;
  const measured = {} as Record<DriverId, Measured>;
  for (const c of CHANNELS) {
    const id = `growth_${c}` as DriverId;
    const now13 = sum(c, -GROWTH_WEEKS, -1);
    const ly13 = sum(c, -GROWTH_WEEKS - 52, -53);
    const hasLastYear = weeksOfHistory >= 52 + GROWTH_WEEKS && ly13 > 0;
    method[c] = hasLastYear ? "last_year" : "run_rate";
    if (!hasLastYear) {
      measured[id] = {
        ...around(id, 0, [], 0.1, 0, 0, "", "No last year yet · ±10 pts"),
      };
      continue;
    }
    const moves: number[] = [];
    for (let end = -SPREAD_WEEKS; end <= -1; end++) {
      const ly = sum(c, end - 3 - 52, end - 52);
      if (ly > 0) moves.push(sum(c, end - 3, end) / ly - 1);
    }
    measured[id] = around(id, now13 / ly13 - 1, moves, 0.1, 0.03, 0.25,
      "Range: 26-week swing",
      "Range: ±10 pts");
  }

  const future = Array.from({ length: H }, (_, k) => ({
    weekStart: weekStart(k),
    start: CHANNELS.map((c) =>
      method[c] === "last_year"
        ? (sales(c, k - 53) + sales(c, k - 52) + sales(c, k - 51)) / 3
        : sum(c, -RUN_RATE_WEEKS, -1) / RUN_RATE_WEEKS,
    ),
  }));
  const lastYearTotal = CHANNELS.every((c) => method[c] === "last_year" || sum(c, -RUN_RATE_WEEKS, -1) === 0)
    ? CHANNELS.reduce((a, c) => a + sum(c, -52, H - 1 - 52), 0)
    : 0;

  const history = Array.from({ length: SPREAD_WEEKS }, (_, i) => {
    const k = i - SPREAD_WEEKS;
    // Stock history counts only when it was recorded for every location that holds stock now.
    const stock = stockWeeks.find((s) => s.complete && s.week.toISOString().slice(0, 10) === weekStart(k));
    return {
      weekStart: weekStart(k),
      sales: CHANNELS.map((c) => sales(c, k)),
      cogs: CHANNELS.reduce((a, c) => a + (at(c, k)?.cogs ?? 0), 0),
      stockCost: stock ? Number(stock.cost) : null,
    };
  });

  // Merchandising: discount in stores and online, and online conversion.
  const retail = { sales: 0, cogs: 0, full: 0 };
  const discounts: number[] = [];
  for (let k = -GROWTH_WEEKS; k <= -1; k++) {
    const wk = { sales: 0, full: 0 };
    for (const c of ["pos", "online"] as const) {
      const r = at(c, k);
      if (!r) continue;
      retail.sales += r.sales;
      retail.cogs += r.cogs;
      retail.full += r.full;
      wk.sales += r.sales;
      wk.full += r.full;
    }
    if (wk.full > 0) discounts.push(1 - wk.sales / wk.full);
  }
  const discount = retail.full > 0 ? Math.max(0, 1 - retail.sales / retail.full) : null;
  measured.discount = around("discount", discount, discounts, 0.03, 0.01, 0.08,
    "Range: 13-week swing",
    "Range: ±3 pts");
  const lastFour = conversion.filter((r) => r.week.getTime() >= now.getTime() - 28 * 86_400_000 - WEEK);
  const views = lastFour.reduce((a, r) => a + r.views, 0);
  const purchases = lastFour.reduce((a, r) => a + r.purchases, 0);
  const conv = views >= 500 ? purchases / views : null;
  const weekly = lastFour.filter((r) => r.views >= 200).map((r) => r.purchases / r.views);
  measured.conversion =
    conv === null
      ? { value: null, worst: 0, base: 0, best: 0, basis: "Needs site visits" }
      : weekly.length >= 4
        ? around("conversion", conv, weekly, conv * 0.1, conv * 0.05, conv * 0.25, "Range: 4-week swing", "")
        : around("conversion", conv, [], conv * 0.1, 0, 0, "", "Range: ±10%");

  // Allocation: share of store sizes in stock today, and how it has moved week to week.
  const today = instock.find((r) => r.week === null);
  const pastWeeks = instock
    .filter((r) => r.week !== null && r.share !== null && r.week.getTime() >= now.getTime() - SPREAD_WEEKS * WEEK)
    .map((r) => r.share!);
  measured.instock = around("instock", today && today.pairs > 0 ? today.share : null, pastWeeks, 0.05, 0.02, 0.1,
    "Range: 26-week swing",
    "Range: ±5 pts");

  // Marketing: back within a year.
  const cohorts = repeat.filter((r) => r.back !== null);
  const recent = cohorts.slice(-4);
  const recentCustomers = recent.reduce((a, r) => a + r.customers, 0);
  const back = recentCustomers > 0 ? recent.reduce((a, r) => a + r.back * r.customers, 0) / recentCustomers : null;
  measured.repeat = around("repeat", back, cohorts.map((r) => r.back), 0.03, 0.02, 0.08,
    "Range: quarterly cohorts",
    "Range: ±3 pts");

  // Suppliers: days late.
  const lateDays = late
    .filter((r) => r.received_at.getTime() > now.getTime() - 365 * 86_400_000)
    .map((r) => r.late)
    .sort((a, b) => a - b);
  const meanLate = lateDays.length ? lateDays.reduce((a, b) => a + b, 0) / lateDays.length : null;
  const p90 = lateDays.length ? lateDays[Math.min(lateDays.length - 1, Math.floor(lateDays.length * 0.9))]! : 0;
  measured.days_late =
    meanLate === null
      ? { value: 0, worst: 14, base: 0, best: 0, basis: "No deliveries yet · worst 14 days" }
      : {
          value: meanLate,
          ...ordered(DRIVER.days_late, { worst: Math.max(p90, Math.round(meanLate) + 7), base: Math.round(meanLate * 10) / 10, best: 0 }),
          basis: `Worst: latest tenth of ${lateDays.length} deliveries`,
        };

  // Past seasons: each assumption's value in each of the last few seasons, and
  // worst and best from the worst and best of them.
  const seasons = pastSeasons(now, SEASONS);
  const firstWeek = -lookback;
  const kOf = (d: Date) => Math.ceil((d.getTime() - thisWeek.getTime()) / WEEK);
  const weeksIn = (season: Season) => ({ from: kOf(season.start), to: kOf(season.end) - 1 });
  const covered = (from: number) => first !== null && from >= firstWeek && from >= Math.ceil((first.getTime() - thisWeek.getTime()) / WEEK);
  const inSeason = (season: Season, d: Date) => d >= season.start && d < season.end;
  const seasonValues: Partial<Record<DriverId, SeasonValue[]>> = {};
  const add = (id: DriverId, season: Season, value: number | null) => {
    if (value === null || !Number.isFinite(value)) return;
    (seasonValues[id] ??= []).push({ season: season.key, value });
  };
  for (const season of seasons) {
    const { from, to } = weeksIn(season);
    // Growth on the same weeks a year before, per channel.
    if (covered(from - 52)) {
      for (const c of CHANNELS) {
        const ly = sum(c, from - 52, to - 52);
        if (ly > 0) add(`growth_${c}` as DriverId, season, sum(c, from, to) / ly - 1);
      }
    }
    // Discount in stores and online.
    if (covered(from)) {
      let sold = 0;
      let full = 0;
      for (let k = from; k <= to; k++) {
        for (const c of ["pos", "online"] as const) {
          sold += at(c, k)?.sales ?? 0;
          full += at(c, k)?.full ?? 0;
        }
      }
      if (full > 0) add("discount", season, Math.max(0, 1 - sold / full));
    }
    // Store in-stock, from weekly snapshots: needs most of the season recorded.
    const shares = instock.filter((r) => r.week !== null && r.share !== null && inSeason(season, r.week)).map((r) => r.share!);
    if (shares.length >= 8) add("instock", season, shares.reduce((a, b) => a + b, 0) / shares.length);
    // Online conversion, from the pixel's weekly counts.
    const weeks = conversion.filter((r) => inSeason(season, r.week));
    const seasonViews = weeks.reduce((a, r) => a + r.views, 0);
    if (weeks.length >= 8 && seasonViews >= 2000) add("conversion", season, weeks.reduce((a, r) => a + r.purchases, 0) / seasonViews);
    // Back within a year, for customers who first bought in the season.
    const cohort = cohortMonths.filter((r) => inSeason(season, r.month));
    const firstBuyers = cohort.reduce((a, r) => a + r.customers, 0);
    if (cohort.length >= 5 && firstBuyers >= 100) add("repeat", season, cohort.reduce((a, r) => a + r.back, 0) / firstBuyers);
    // Days late, for deliveries due in the season.
    const due = late.filter((r) => inSeason(season, r.expected_at));
    if (due.length >= 3) add("days_late", season, due.reduce((a, r) => a + r.late, 0) / due.length);
  }
  for (const d of DRIVERS) {
    const m = measured[d.id];
    if (m.value === null) continue;
    measured[d.id] = fromSeasons(d.id, m.value, seasonValues[d.id] ?? [], m);
  }

  // How the base method would have done: at each past season's start, the same
  // weeks a year before grown at the 13 weeks' pace then, against what sold.
  const seasonChecks: SeasonCheck[] = [];
  for (const season of seasons) {
    const start = kOf(season.start);
    const end = start + H - 1;
    if (end > -1 || !covered(start - 52 - GROWTH_WEEKS - 1)) continue;
    let forecast = 0;
    let actual = 0;
    let ok = true;
    for (const c of CHANNELS) {
      const ly13 = sum(c, start - GROWTH_WEEKS - 52, start - 53);
      const now13 = sum(c, start - GROWTH_WEEKS, start - 1);
      if (ly13 <= 0) {
        if (now13 > 0) ok = false;
        continue;
      }
      const growth = now13 / ly13 - 1;
      for (let k = start; k <= end; k++) {
        forecast += ((sales(c, k - 53) + sales(c, k - 52) + sales(c, k - 51)) / 3) * (1 + growth);
        actual += sales(c, k);
      }
    }
    if (ok && forecast > 0) seasonChecks.push({ season: season.key, weeks: H, forecast, actual });
  }

  // Wholesale margin, last 26 weeks.
  let whSales = 0;
  let whCogs = 0;
  for (let k = -SPREAD_WEEKS; k <= -1; k++) {
    whSales += at("wholesale", k)?.sales ?? 0;
    whCogs += at("wholesale", k)?.cogs ?? 0;
  }

  const ret = returning[0];
  const receiptList: Receipt[] = receipts.map((r) => ({
    category: r.category,
    expectedAt: (r.expected_at ?? now).toISOString().slice(0, 10),
    cost: Number(r.cost),
  }));

  return {
    today: now.toISOString().slice(0, 10),
    horizonWeeks: H,
    targetCoverWeeks: policy.targetCoverWeeks,
    history,
    future,
    method,
    lastYearTotal,
    seasonChecks,
    retailCostRatio: retail.full > 0 ? retail.cogs / retail.full : 0,
    wholesaleMargin: whSales > 0 ? (whSales - whCogs) / whSales : 0.5,
    returningShare: ret?.all_sales && Number(ret.all_sales) > 0 ? Number(ret.returning ?? 0) / Number(ret.all_sales) : 0,
    categories: categories.map((c) => ({ category: c.category, weeklyCogs: c.weeklyCogs, stockCost: c.stockCost })),
    receipts: receiptList,
    measured,
  };
}

export async function loadSavedAssumptions(brandId: string, db?: Queryable) {
  const rows = await query<{ driver: string; worst: string; base: string; best: string; updated_at: Date; name: string | null }>(
    `select a.driver, a.worst::text, a.base::text, a.best::text, a.updated_at, u.name
       from scenario_assumptions a left join users u on u.id = a.updated_by
      where a.brand_id = $1`,
    [brandId],
    db,
  );
  return rows.map((r) => ({
    driver: r.driver,
    worst: Number(r.worst),
    base: Number(r.base),
    best: Number(r.best),
    updatedAt: r.updated_at.toISOString(),
    updatedBy: r.name,
  }));
}

// Every tab shows the shared assumptions, so the forecast input is worked out once and kept
// (see page-cache.ts): again each day, or after an hour. Within one server, a minute's copy is reused.
const cache = new Map<string, { at: number; input: Promise<ForecastInput> }>();
const TTL = 60_000;
const day = () => new Date().toISOString().slice(0, 10);
const keyFor = (horizonWeeks: number, targetCoverWeeks: number) => `forecast-input|${horizonWeeks}|${targetCoverWeeks}`;

export function clearScenarioCache(brandId?: string) {
  for (const key of [...cache.keys()]) if (!brandId || key.startsWith(brandId)) cache.delete(key);
}

/** Works the forecast input out now and keeps it (nightly, and after a deploy). */
export async function warmScenario(brandId: string) {
  const policy = await loadFinancePolicy(brandId);
  clearScenarioCache(brandId);
  await recompute(brandId, keyFor(policy.horizonWeeks, policy.targetCoverWeeks), () => loadForecastInput(brandId, new Date()), { version: day() });
}

/** The forecast input and the assumptions everyone shares, for one brand. */
export async function loadScenario(brandId: string, db?: Queryable): Promise<{ input: ForecastInput; assumptions: Assumptions }> {
  const policy = await loadFinancePolicy(brandId, db);
  const key = `${brandId}|${policy.horizonWeeks}|${policy.targetCoverWeeks}`;
  const hit = cache.get(key);
  let input: Promise<ForecastInput>;
  if (!db && hit && Date.now() - hit.at < TTL) input = hit.input;
  else {
    input = db
      ? loadForecastInput(brandId, new Date(), db)
      : cached(brandId, keyFor(policy.horizonWeeks, policy.targetCoverWeeks), () => loadForecastInput(brandId, new Date()), {
          version: day(),
          maxAgeMs: 3600_000,
        });
    if (!db) {
      cache.set(key, { at: Date.now(), input });
      input.catch(() => cache.delete(key));
    }
  }
  const [resolved, saved] = await Promise.all([input, loadSavedAssumptions(brandId, db)]);
  return { input: resolved, assumptions: mergeAssumptions(resolved.measured, saved) };
}

export async function saveAssumptions(
  brandId: string,
  userId: string,
  changes: { driver: DriverId; worst: number; base: number; best: number }[],
  resets: DriverId[],
  db?: Queryable,
) {
  for (const c of changes) {
    const def = DRIVER[c.driver];
    if (!def) continue;
    const v = ordered(def, c);
    await query(
      `insert into scenario_assumptions (brand_id, driver, worst, base, best, updated_by) values ($1, $2, $3, $4, $5, $6)
       on conflict (brand_id, driver) do update set worst = excluded.worst, base = excluded.base, best = excluded.best,
         updated_by = excluded.updated_by, updated_at = now()`,
      [brandId, def.id, v.worst, v.base, v.best, userId],
      db,
    );
  }
  if (resets.length) await query(`delete from scenario_assumptions where brand_id = $1 and driver = any($2::text[])`, [brandId, resets], db);
}
