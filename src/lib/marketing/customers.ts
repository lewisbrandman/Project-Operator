import { createHash } from "node:crypto";
import { query, queryOne, type Queryable } from "@/lib/db";
import { quantile } from "@/lib/merch/engagement";
import { resolvePeople } from "./identity";
import {
  type BgNbd,
  expectedOrders,
  expectedSpend,
  fitBgNbd,
  fitGammaGamma,
  type GammaGamma,
  pAlive,
  type Rfm,
  rfmFrom,
  spendFrequencyCorrelation,
} from "./ltv";

/*
 * Customers, scored from Shopify orders. Only Shopify's customer id is held:
 * no names, emails, phones or addresses. Wholesale and cancelled orders are
 * left out, and spend is net of discounts and refunds.
 */

const DAY = 86_400_000;

export const SEGMENTS = ["best", "new", "second_order_due", "active", "at_risk", "lapsed"] as const;
export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_TEXT: Record<Segment, { name: string; who: string; tone: string }> = {
  best: { name: "Best customers", who: "Of the customers still likely to be buying, the tenth worth most over the next year", tone: "good" },
  new: { name: "New", who: "One order, recent enough that a second is still on its usual way", tone: "" },
  second_order_due: { name: "Due a second order", who: "One order, and past the point where most repeat customers have reordered", tone: "warn" },
  active: { name: "Regulars", who: "Two or more orders and probably still buying", tone: "good" },
  at_risk: { name: "Slipping", who: "Two or more orders, but quiet for longer than their usual gap", tone: "warn" },
  lapsed: { name: "Lapsed", who: "Long past their usual gap, or one order long ago", tone: "bad" },
};

/**
 * Lists the marketing tab hands over, each with a random holdout to measure
 * what the list really did. A "send" list is who to message; a "protect" list
 * is who to leave out of discounts.
 */
export const LISTS = {
  second_order: {
    name: "Second order",
    who: "One order, past the brand's usual gap to a second, and not yet lapsed",
    send: "A first message at the median gap and a second at day 60: the styles most often bought next after their first, in their size and in stock. No discount if they paid full price",
    holdoutPct: 10,
    kind: "send",
  },
  protect_full_price: {
    name: "Protect full price",
    who: "Two or more orders, 80% or more of their units at full price",
    send: "Leave them out of markdown emails and cart discounts. Cart reminders carry no discount and clearance isn't sent",
    holdoutPct: 10,
    kind: "protect",
  },
  win_back: {
    name: "Win back the valuable",
    who: "Top 30% by value if still active, with under a 50% chance they still are",
    send: "A reason to come back: new arrivals in what they bought before",
    holdoutPct: 15,
    kind: "send",
  },
  both_channels: {
    name: "Both channels",
    who: "Above-median value, two or more orders, all in one channel, in a region with a store",
    send: "What the other channel offers them, with no discount",
    holdoutPct: 10,
    kind: "send",
  },
} as const;
export type ListId = keyof typeof LISTS;

/** True when this customer is held out of this list. Stable: the same customer stays in the same group. */
export function inHoldout(list: string, ref: string, pct: number) {
  const n = createHash("sha256").update(`${list}:${ref}`).digest().readUInt32BE(0);
  return n % 100 < pct;
}

export function refHash(ref: string) {
  return createHash("sha256").update(ref, "utf8").digest("hex");
}

/** "gid://shopify/Customer/123" → "123", the id an email tool matches on. */
export const customerNumber = (ref: string) => ref.split("/").pop() ?? ref;

/**
 * Shopify asked for a customer to be erased: drop their id from orders, their
 * email and phone keys, and the scores of the person they were part of, and
 * keep only a hash so a later sync can't bring them back. The person's other
 * records are re-grouped and re-scored with the next refresh.
 */
export async function redactCustomer(brandId: string, ref: string, db?: Queryable) {
  await query(`insert into customer_redactions (brand_id, ref_hash) values ($1, $2) on conflict do nothing`, [brandId, refHash(ref)], db);
  const person = await queryOne<{ person_ref: string | null }>(
    `select person_ref from customer_identities where brand_id = $1 and customer_ref = $2`,
    [brandId, ref],
    db,
  );
  const orders = await query(`update orders set customer_ref = null where brand_id = $1 and customer_ref = $2 returning id`, [brandId, ref], db);
  await query(`delete from customer_identities where brand_id = $1 and customer_ref = $2`, [brandId, ref], db);
  await query(`delete from customer_values where brand_id = $1 and customer_ref = any($2::text[])`, [brandId, [ref, person?.person_ref ?? ref]], db);
  return { orders: orders.length };
}

/** What Operator holds on a customer, for a Shopify data request. */
export async function customerDataHeld(brandId: string, ref: string, db?: Queryable) {
  const row = await queryOne<{ orders: number; scored: boolean }>(
    `select (select count(*)::int from orders where brand_id = $1 and customer_ref = $2) as orders,
            exists (select 1 from customer_values cv where cv.brand_id = $1 and cv.customer_ref in (
              select coalesce(ci.person_ref, $2) from (select $2::text as ref) x
                left join customer_identities ci on ci.brand_id = $1 and ci.customer_ref = x.ref)) as scored`,
    [brandId, ref],
    db,
  );
  return row ?? { orders: 0, scored: false };
}

export type CustomerHistory = {
  ref: string;
  days: { day: Date; amount: number; channels: Set<string>; region: string | null; orderIds: string[] }[];
};

export type Policy = { nudgeDays: number; lapseDays: number };

/**
 * One order customers are judged against the brand's second-order curve: a
 * nudge once they pass the median gap to a second order, lapsed past the 90th
 * percentile. Bounded so thin data still gives sensible windows.
 */
export function secondOrderWindows(gapsDays: number[]): Policy & { p50: number | null; p80: number | null; p90: number | null; n: number } {
  const sorted = [...gapsDays].sort((p, q) => p - q);
  const p50 = sorted.length ? quantile(sorted, 0.5) : null;
  const p80 = sorted.length ? quantile(sorted, 0.8) : null;
  const p90 = sorted.length ? quantile(sorted, 0.9) : null;
  const nudgeDays = Math.round(Math.min(120, Math.max(14, p50 ?? 45)));
  const lapseDays = Math.round(Math.min(365, Math.max(nudgeDays + 30, p90 ?? 150)));
  return { p50, p80, p90, n: sorted.length, nudgeDays, lapseDays };
}

/** The Second order rule's timing: a first message at the brand's median gap, a second at day 60, never closer than three weeks apart. */
export const SECOND_ORDER = { secondMessageDay: 60, minDaysBetween: 21 };

export function secondOrderSchedule(policy: Policy) {
  const first = policy.nudgeDays;
  const second = Math.max(SECOND_ORDER.secondMessageDay, first + SECOND_ORDER.minDaysBetween);
  return { first, second, stop: policy.lapseDays, twoMessages: second < policy.lapseDays };
}

/** Where a customer stands. "best" is applied afterwards, to the top tenth by predicted value. */
export function segmentFor(rfm: Pick<Rfm, "x">, alive: number, daysSinceFirst: number, policy: Policy): Exclude<Segment, "best"> {
  if (rfm.x === 0) {
    if (daysSinceFirst <= policy.nudgeDays) return "new";
    return daysSinceFirst <= policy.lapseDays ? "second_order_due" : "lapsed";
  }
  if (alive < 0.2) return "lapsed";
  return alive < 0.5 ? "at_risk" : "active";
}

type OrderRow = { id: string; ref: string; created_at: Date; channel: string; region_code: string | null; net: string; deep: boolean };
type LineRow = { order_id: string; family: string; title: string; product_id: string; size: string | null; units: number; deep: boolean; full: boolean };

/** Order histories by customer, net of refunds, wholesale and cancellations left out. */
async function loadOrders(brandId: string, asOf: Date, db?: Queryable) {
  return query<OrderRow>(
    `with lines as (
       select l.order_id, sum(l.net_amount) as net,
              -- 30% off or more on any line, against the variant's price
              bool_or(v.price > 0 and l.net_quantity > 0 and l.net_amount / l.net_quantity <= v.price * 0.7) as deep
         from order_lines l left join variants v on v.id = l.variant_id
        where l.brand_id = $1
        group by l.order_id)
     select o.id, o.person_ref as ref, o.created_at, o.channel, o.region_code, x.net, coalesce(x.deep, false) as deep
       from orders o join lines x on x.order_id = o.id
      where o.brand_id = $1 and o.person_ref is not null and o.cancelled_at is null
        and o.channel <> 'wholesale' and o.created_at <= $2
      order by o.person_ref, o.created_at`,
    [brandId, asOf],
    db,
  );
}

const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export function historiesFrom(rows: Pick<OrderRow, "id" | "ref" | "created_at" | "channel" | "region_code" | "net">[]) {
  const byRef = new Map<string, CustomerHistory>();
  for (const r of rows) {
    let h = byRef.get(r.ref);
    if (!h) byRef.set(r.ref, (h = { ref: r.ref, days: [] }));
    const day = dayOf(new Date(r.created_at));
    let d = h.days.find((x) => x.day.getTime() === day.getTime());
    if (!d) h.days.push((d = { day, amount: 0, channels: new Set(), region: r.region_code, orderIds: [] }));
    d.amount += Number(r.net);
    d.channels.add(r.channel);
    d.orderIds.push(r.id);
  }
  // A day whose orders were all refunded is not a purchase.
  for (const h of byRef.values()) {
    h.days = h.days.filter((d) => d.amount > 0).sort((p, q) => p.day.getTime() - q.day.getTime());
  }
  return [...byRef.values()].filter((h) => h.days.length > 0);
}

export type ModelNotes = {
  secondOrder: ReturnType<typeof secondOrderWindows>;
  spendFrequencyCorrelation: number | null;
  coverage: { pos: number | null; online: number | null; posOrders: number; onlineOrders: number };
  regions: { code: string; orders: number; returningShare: number }[];
  windowDays: number;
  shrinkBuyers: number;
  minBuyers: number;
};

export const FRONT_DOOR = { windowDays: 90, shrinkBuyers: 100, minBuyers: 100, lift: 1.2, weakLift: 0.8, weakDeepShare: 0.5, weakFirstTimeShare: 0.4 };

/** Protect full price: customers with two or more orders and 80% or more of their units at full price (95% of the price or more). */
export const PROTECT = { minOrders: 2, fullPriceShare: 0.8, fullPriceAt: 0.95 };

/** Second order picks: the families most often bought next, from at least this many customers, else the brand's own. */
export const PICKS = { perFamily: 8, minCustomers: 10 };

/** Order lines for the given orders, with each line's family, size and whether it sold at full price or 30% off or more. */
async function loadLines(brandId: string, orderIds: string[], db?: Queryable) {
  const byOrder = new Map<string, LineRow[]>();
  for (let i = 0; i < orderIds.length; i += 20_000) {
    const rows = await query<LineRow>(
      `select l.order_id, lower(btrim(p.title)) as family, p.title, p.id as product_id, v.size, l.net_quantity as units,
              (v.price > 0 and l.net_amount / l.net_quantity <= v.price * 0.7) as deep,
              (v.price > 0 and l.net_amount / l.net_quantity >= v.price * $3::numeric) as full
         from order_lines l join variants v on v.id = l.variant_id join products p on p.id = v.product_id
        where l.brand_id = $1 and l.order_id = any($2::uuid[]) and l.net_quantity > 0`,
      [brandId, orderIds.slice(i, i + 20_000), PROTECT.fullPriceAt],
      db,
    );
    for (const l of rows) byOrder.set(l.order_id, [...(byOrder.get(l.order_id) ?? []), l]);
  }
  return byOrder;
}

/** The largest key by units, ties to the first seen. */
function mostUnits(lines: LineRow[], key: (l: LineRow) => string | null) {
  const units = new Map<string, number>();
  for (const l of lines) {
    const k = key(l);
    if (k) units.set(k, (units.get(k) ?? 0) + l.units);
  }
  let best: string | null = null;
  for (const [k, u] of units) if (best === null || u > units.get(best)!) best = k;
  return best;
}

/** What each customer's first order held, and how much of everything they bought was at full price. */
export function purchaseMix(h: CustomerHistory, linesByOrder: Map<string, LineRow[]>) {
  const all = h.days.flatMap((d) => d.orderIds.flatMap((id) => linesByOrder.get(id) ?? []));
  const first = h.days[0]!.orderIds.flatMap((id) => linesByOrder.get(id) ?? []);
  const units = all.reduce((s, l) => s + l.units, 0);
  const full = all.filter((l) => l.full).reduce((s, l) => s + l.units, 0);
  return {
    full_price_share: units ? Math.round((full / units) * 10_000) / 10_000 : null,
    first_full_price: first.length ? first.every((l) => l.full) : null,
    first_family: mostUnits(first, (l) => l.family),
    first_size: mostUnits(first, (l) => l.size),
  };
}

/**
 * For each style family a customer can start with, the families its
 * customers most often bought in their second order. Counted per customer,
 * among those who placed one.
 */
export function secondOrderPicks(histories: CustomerHistory[], linesByOrder: Map<string, LineRow[]>) {
  const pairs = new Map<string, Map<string, number>>();
  const starters = new Map<string, number>();
  const add = (from: string, to: string) => {
    const m = pairs.get(from) ?? new Map<string, number>();
    m.set(to, (m.get(to) ?? 0) + 1);
    pairs.set(from, m);
  };
  for (const h of histories) {
    if (h.days.length < 2) continue;
    const firsts = new Set(h.days[0]!.orderIds.flatMap((id) => (linesByOrder.get(id) ?? []).map((l) => l.family)));
    const seconds = new Set(h.days[1]!.orderIds.flatMap((id) => (linesByOrder.get(id) ?? []).map((l) => l.family)));
    if (!firsts.size || !seconds.size) continue;
    for (const f of [...firsts, "*"]) {
      starters.set(f, (starters.get(f) ?? 0) + 1);
      for (const g of seconds) add(f, g);
    }
  }
  // Cross-sell: a family's own next buys, ranked by how much more often its
  // starters bought them than every second-order customer did (lift), so a
  // style that everyone buys anyway doesn't crowd out a real pairing.
  const all = pairs.get("*") ?? new Map<string, number>();
  const allN = starters.get("*") ?? 0;
  const out: { family: string; rank: number; next_family: string; customers: number; share: number; lift: number }[] = [];
  for (const [family, m] of pairs) {
    const n = starters.get(family) ?? 0;
    [...m.entries()]
      .filter(([, c]) => c >= PICKS.minCustomers || family === "*")
      .map(([next, c]) => {
        const base = allN ? (all.get(next) ?? 0) / allN : 0;
        return { next, c, lift: family === "*" || !base ? 1 : c / n / base };
      })
      .sort((p, q) => (family === "*" ? 0 : q.lift - p.lift) || q.c - p.c || p.next.localeCompare(q.next))
      .slice(0, PICKS.perFamily)
      .forEach(({ next, c, lift }, i) =>
        out.push({ family, rank: i + 1, next_family: next, customers: c, share: Math.round((c / n) * 10_000) / 10_000, lift: Math.round(lift * 1000) / 1000 }),
      );
  }
  return out;
}

/**
 * Fits the models on a brand's orders and writes each customer's value,
 * segment, the front-door score of each style family and the model's notes.
 */
export async function refreshCustomerValues(brandId: string, asOf = new Date(), db?: Queryable) {
  // Records that turn out to be one person are scored as one.
  await resolvePeople(brandId, db);
  const rows = await loadOrders(brandId, asOf, db);
  const histories = historiesFrom(rows);
  if (histories.length < 50) {
    await query(`delete from customer_values where brand_id = $1`, [brandId], db);
    await query(`delete from second_order_picks where brand_id = $1`, [brandId], db);
    await query(`delete from style_retention where brand_id = $1`, [brandId], db);
    await query(`delete from ltv_models where brand_id = $1`, [brandId], db);
    return { customers: histories.length, fitted: false as const };
  }

  const rfms = histories.map((h) => rfmFrom(h.days, asOf));
  const bg: BgNbd = fitBgNbd(rfms);
  const gg: GammaGamma | null = fitGammaGamma(rfms);
  const meanOrder = histories.reduce((s, h) => s + h.days.reduce((t, d) => t + d.amount, 0) / h.days.length, 0) / histories.length;

  // The send day is when customers come back on their own: a customer who
  // was messaged between their first and second order doesn't count, so the
  // day keeps moving with the brand's own unprompted returns.
  const messaged = new Map<string, Date[]>();
  for (const r of await query<{ person_ref: string; sent_on: Date }>(
    `select person_ref, sent_on from outreach_sends where brand_id = $1 and not held_back and sent_on <= $2::date`,
    [brandId, asOf],
    db,
  ))
    messaged.set(r.person_ref, [...(messaged.get(r.person_ref) ?? []), new Date(r.sent_on)]);
  const unprompted = (h: CustomerHistory) =>
    !(messaged.get(h.ref) ?? []).some((d) => d.getTime() >= h.days[0]!.day.getTime() - DAY && d.getTime() <= h.days[1]!.day.getTime());
  const gaps = histories.filter((h) => h.days.length > 1 && unprompted(h)).map((h) => (h.days[1]!.day.getTime() - h.days[0]!.day.getTime()) / DAY);
  const windows = secondOrderWindows(gaps);

  const linesByOrder = await loadLines(brandId, histories.flatMap((h) => h.days.flatMap((d) => d.orderIds)), db);

  const scored = histories.map((h, i) => {
    const rfm = rfms[i]!;
    const first = h.days[0]!;
    const alive = pAlive(bg, rfm);
    const orders52 = expectedOrders(bg, rfm, 52);
    const perOrder = expectedSpend(gg, rfm, meanOrder);
    const sinceFirst = (asOf.getTime() - first.day.getTime()) / DAY;
    const channels = [...new Set(h.days.flatMap((d) => [...d.channels]))].sort();
    return {
      customer_ref: h.ref,
      first_order_at: first.day.toISOString(),
      last_order_at: h.days[h.days.length - 1]!.day.toISOString(),
      orders: h.days.length,
      spend: round2(h.days.reduce((s, d) => s + d.amount, 0)),
      second_order_at: h.days[1]?.day.toISOString() ?? null,
      spend_90d: sinceFirst >= 90 ? round2(h.days.filter((d) => d.day.getTime() - first.day.getTime() <= 90 * DAY).reduce((s, d) => s + d.amount, 0)) : null,
      first_channel: first.channels.has("pos") ? "pos" : [...first.channels][0] ?? null,
      first_region: first.region,
      channels,
      p_alive: Math.round(alive * 10_000) / 10_000,
      expected_orders_52w: Math.round(orders52 * 1000) / 1000,
      expected_spend_order: round2(perOrder),
      value_52w: round2(orders52 * perOrder),
      segment: segmentFor(rfm, alive, sinceFirst, windows) as Segment,
      ...purchaseMix(h, linesByOrder),
    };
  });
  // The best customers: the top tenth by predicted value of the customers still likely to be buying.
  const cut = quantile(
    scored
      .filter((s) => s.p_alive >= 0.5)
      .map((s) => s.value_52w)
      .sort((p, q) => p - q),
    0.9,
  );
  for (const s of scored) if (cut !== null && s.value_52w >= cut && s.p_alive >= 0.5 && s.value_52w > 0) s.segment = "best";

  await query(`delete from customer_values where brand_id = $1`, [brandId], db);
  for (let i = 0; i < scored.length; i += 5000) {
    await query(
      `insert into customer_values (brand_id, customer_ref, first_order_at, last_order_at, orders, spend, second_order_at, spend_90d,
              first_channel, first_region, channels, p_alive, expected_orders_52w, expected_spend_order, value_52w, segment,
              full_price_share, first_full_price, first_family, first_size)
       select $1, r.customer_ref, r.first_order_at, r.last_order_at, r.orders, r.spend, r.second_order_at, r.spend_90d,
              r.first_channel, r.first_region, r.channels, r.p_alive, r.expected_orders_52w, r.expected_spend_order, r.value_52w, r.segment,
              r.full_price_share, r.first_full_price, r.first_family, r.first_size
         from jsonb_to_recordset($2::jsonb) as r(customer_ref text, first_order_at timestamptz, last_order_at timestamptz, orders int,
              spend numeric, second_order_at timestamptz, spend_90d numeric, first_channel text, first_region text, channels text[],
              p_alive numeric, expected_orders_52w numeric, expected_spend_order numeric, value_52w numeric, segment text,
              full_price_share numeric, first_full_price boolean, first_family text, first_size text)`,
      [brandId, JSON.stringify(scored.slice(i, i + 5000))],
      db,
    );
  }

  const families = await scoreFrontDoors(brandId, histories, scored, linesByOrder, asOf, db);
  const picks = secondOrderPicks(histories, linesByOrder);
  await query(`delete from second_order_picks where brand_id = $1`, [brandId], db);
  await query(
    `insert into second_order_picks (brand_id, family, rank, next_family, customers, share, lift)
     select $1, r.family, r.rank, r.next_family, r.customers, r.share, r.lift
       from jsonb_to_recordset($2::jsonb) as r(family text, rank int, next_family text, customers int, share numeric, lift numeric)`,
    [brandId, JSON.stringify(picks)],
    db,
  );

  const coverage = await queryOne<{ pos: number; pos_with: number; online: number; online_with: number }>(
    `select count(*) filter (where channel = 'pos')::int as pos,
            count(*) filter (where channel = 'pos' and customer_ref is not null)::int as pos_with,
            count(*) filter (where channel = 'online')::int as online,
            count(*) filter (where channel = 'online' and customer_ref is not null)::int as online_with
       from orders where brand_id = $1 and cancelled_at is null and created_at > $2::timestamptz - interval '90 days' and created_at <= $2`,
    [brandId, asOf],
    db,
  );
  const notes: ModelNotes = {
    secondOrder: windows,
    spendFrequencyCorrelation: spendFrequencyCorrelation(rfms),
    coverage: {
      pos: coverage?.pos ? coverage.pos_with / coverage.pos : null,
      online: coverage?.online ? coverage.online_with / coverage.online : null,
      posOrders: coverage?.pos ?? 0,
      onlineOrders: coverage?.online ?? 0,
    },
    regions: regionMaturity(histories, asOf),
    windowDays: FRONT_DOOR.windowDays,
    shrinkBuyers: FRONT_DOOR.shrinkBuyers,
    minBuyers: FRONT_DOOR.minBuyers,
  };
  await query(
    `insert into ltv_models (brand_id, fitted_at, as_of, customers, bgnbd, gamma_gamma, notes) values ($1, now(), $2, $3, $4, $5, $6)
     on conflict (brand_id) do update set fitted_at = now(), as_of = excluded.as_of, customers = excluded.customers,
       bgnbd = excluded.bgnbd, gamma_gamma = excluded.gamma_gamma, notes = excluded.notes`,
    [brandId, asOf, scored.length, JSON.stringify(bg), gg ? JSON.stringify(gg) : null, JSON.stringify(notes)],
    db,
  );
  return { customers: scored.length, fitted: true as const, families, bgnbd: bg, gammaGamma: gg };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Share of each region's identified orders, over the last 90 days, that came from returning customers. */
export function regionMaturity(histories: CustomerHistory[], asOf: Date) {
  const since = asOf.getTime() - 90 * DAY;
  const by = new Map<string, { orders: number; returning: number }>();
  for (const h of histories) {
    h.days.forEach((d, i) => {
      if (d.day.getTime() < since || !d.region) return;
      const r = by.get(d.region) ?? { orders: 0, returning: 0 };
      r.orders += 1;
      if (i > 0) r.returning += 1;
      by.set(d.region, r);
    });
  }
  return [...by.entries()]
    .map(([code, r]) => ({ code, orders: r.orders, returningShare: r.returning / r.orders }))
    .sort((p, q) => q.orders - p.orders);
}

/**
 * The front-door score: how often a style family's first-time buyers order
 * again within 90 days, against what buyers like them would do anyway (same
 * first channel, discount band and month), shrunk toward the brand's rate so
 * that a few lucky buyers do not crown a style. A correlation, not proof:
 * pushing it should be tested against a holdout.
 */
async function scoreFrontDoors(
  brandId: string,
  histories: CustomerHistory[],
  scored: { customer_ref: string; value_52w: number }[],
  linesByOrder: Map<string, LineRow[]>,
  asOf: Date,
  db?: Queryable,
) {
  const windowMs = FRONT_DOOR.windowDays * DAY;
  const valueOf = new Map(scored.map((s) => [s.customer_ref, s.value_52w]));

  type Buyer = { ref: string; stratum: string; returned: boolean; families: Map<string, { deep: boolean }>; store: boolean };
  const buyers: Buyer[] = [];
  const units = new Map<string, { firstFull: number; firstDeep: number; returning: number; title: string; products: Set<string> }>();
  for (const h of histories) {
    h.days.forEach((d, i) => {
      for (const id of d.orderIds) {
        for (const l of linesByOrder.get(id) ?? []) {
          const u = units.get(l.family) ?? { firstFull: 0, firstDeep: 0, returning: 0, title: l.title, products: new Set() };
          u.products.add(l.product_id);
          if (i > 0) u.returning += l.units;
          else if (l.deep) u.firstDeep += l.units;
          else u.firstFull += l.units;
          units.set(l.family, u);
        }
      }
    });
    const first = h.days[0]!;
    if (asOf.getTime() - first.day.getTime() < windowMs) continue;
    const families = new Map<string, { deep: boolean }>();
    let deep = false;
    for (const id of first.orderIds) {
      for (const l of linesByOrder.get(id) ?? []) {
        families.set(l.family, { deep: (families.get(l.family)?.deep ?? false) || l.deep });
        deep ||= l.deep;
      }
    }
    if (!families.size) continue;
    const store = first.channels.has("pos");
    const month = first.day.toISOString().slice(0, 7);
    buyers.push({
      ref: h.ref,
      stratum: `${store ? "pos" : "online"}|${deep ? "deep" : "full"}|${month}`,
      returned: !!h.days[1] && h.days[1].day.getTime() - first.day.getTime() <= windowMs,
      families,
      store,
    });
  }
  const strata = new Map<string, { n: number; returned: number }>();
  for (const b of buyers) {
    const s = strata.get(b.stratum) ?? { n: 0, returned: 0 };
    s.n += 1;
    if (b.returned) s.returned += 1;
    strata.set(b.stratum, s);
  }
  const brandRate = buyers.length ? buyers.filter((b) => b.returned).length / buyers.length : 0;
  const rate = (stratum: string) => {
    const s = strata.get(stratum)!;
    return s.returned / s.n;
  };

  const fam = new Map<string, { n: number; returned: number; expected: number; deep: number; store: number; value: number }>();
  for (const b of buyers) {
    for (const [family, f] of b.families) {
      const r = fam.get(family) ?? { n: 0, returned: 0, expected: 0, deep: 0, store: 0, value: 0 };
      r.n += 1;
      if (b.returned) r.returned += 1;
      r.expected += rate(b.stratum);
      if (f.deep) r.deep += 1;
      if (b.store) r.store += 1;
      r.value += valueOf.get(b.ref) ?? 0;
      fam.set(family, r);
    }
  }
  const out = [...units.entries()].map(([family, u]) => {
    const r = fam.get(family) ?? { n: 0, returned: 0, expected: 0, deep: 0, store: 0, value: 0 };
    const liftRaw = r.expected > 0 ? r.returned / r.expected : null;
    const vsBrand = r.n && brandRate > 0 ? r.returned / r.n / brandRate : 1;
    const k = FRONT_DOOR.shrinkBuyers;
    const shrink = (v: number) => Math.round(((v * r.n + k) / (r.n + k)) * 1000) / 1000;
    return {
      family,
      title: u.title,
      product_ids: [...u.products],
      first_buyers: r.n,
      returned: r.returned,
      expected: round2(r.expected),
      lift_raw: liftRaw === null ? null : Math.round(liftRaw * 1000) / 1000,
      lift: shrink(liftRaw ?? 1),
      vs_brand: shrink(vsBrand),
      discounted_share: r.n ? Math.round((r.deep / r.n) * 10_000) / 10_000 : 0,
      store_share: r.n ? Math.round((r.store / r.n) * 10_000) / 10_000 : 0,
      value_52w: r.n ? round2(r.value / r.n) : null,
      units_first_full: u.firstFull,
      units_first_deep: u.firstDeep,
      units_returning: u.returning,
      window_days: FRONT_DOOR.windowDays,
    };
  });
  await query(`delete from style_retention where brand_id = $1`, [brandId], db);
  await query(
    `insert into style_retention (brand_id, family, title, product_ids, first_buyers, returned, expected, lift_raw, lift, discounted_share,
            store_share, value_52w, units_first_full, units_first_deep, units_returning, window_days, vs_brand)
     select $1, r.family, r.title, r.product_ids, r.first_buyers, r.returned, r.expected, r.lift_raw, r.lift, r.discounted_share,
            r.store_share, r.value_52w, r.units_first_full, r.units_first_deep, r.units_returning, r.window_days, r.vs_brand
       from jsonb_to_recordset($2::jsonb) as r(family text, title text, product_ids uuid[], first_buyers int, returned int, expected numeric,
            lift_raw numeric, lift numeric, discounted_share numeric, store_share numeric, value_52w numeric, units_first_full int,
            units_first_deep int, units_returning int, window_days int, vs_brand numeric)`,
    [brandId, JSON.stringify(out)],
    db,
  );
  return out.length;
}

export type FrontDoorCall = "front_door" | "weak_front_door" | "usual" | "too_few";

/** Reads a family's score the way the research suggests; the thresholds are starting points to tune. */
export function frontDoorCall(s: {
  first_buyers: number;
  lift: number;
  vs_brand: number;
  discounted_share: number;
  units_first_full: number;
  units_first_deep: number;
  units_returning: number;
}): FrontDoorCall {
  if (s.first_buyers < FRONT_DOOR.minBuyers) return "too_few";
  const units = s.units_first_full + s.units_first_deep + s.units_returning;
  const firstTime = units ? (s.units_first_full + s.units_first_deep) / units : 0;
  // Weak front door is judged against the brand as a whole: the point is that the markdown brings in buyers who don't return.
  if (s.vs_brand <= FRONT_DOOR.weakLift && s.discounted_share >= FRONT_DOOR.weakDeepShare && firstTime >= FRONT_DOOR.weakFirstTimeShare) return "weak_front_door";
  return s.lift >= FRONT_DOOR.lift ? "front_door" : "usual";
}
