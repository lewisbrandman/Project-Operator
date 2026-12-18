import { createHash } from "node:crypto";
import { query, queryOne, type Queryable } from "@/lib/db";
import { type ItemEvent, type StorefrontEvents, variantNumber } from "@/lib/merch/events";
import type { RankedItem } from "@/lib/merch/types";

/*
 * Anonymous shoppers on the site. The Operator pixel sends Shopify's browser
 * id only for shoppers who allow analytics; Operator keeps a hash of it salted
 * per brand, never the id itself, and deletes visits after 30 days. A visit
 * ends after 30 minutes without activity.
 */

const VISIT_GAP_MS = 30 * 60_000;
export const KEEP_DAYS = 30;
/** One shopper in ten sees the region's order, unpersonalised, so the difference can be measured. */
export const HOLDOUT_PCT = 10;

export function shopperKey(salt: string, sid: string) {
  return createHash("sha256").update(`${salt}:${sid}`).digest("hex").slice(0, 32);
}

export function armFor(shopper: string): "ruled" | "holdout" {
  return parseInt(shopper.slice(0, 8), 16) % 100 < HOLDOUT_PCT ? "holdout" : "ruled";
}

/** Where a visit starts, from the page's path: "/fr-ca/collections/polos" → "collection:polos". */
export function landingFor(path: string) {
  const parts = path.split("?")[0]!.split("/").filter(Boolean);
  if (parts[0] && /^[a-z]{2}(-[a-z]{2})?$/i.test(parts[0]) && parts.length > 0 && !["collections", "products", "search", "pages"].includes(parts[0])) parts.shift();
  if (!parts.length) return "home";
  if (parts[0] === "collections" && parts[1] && parts[2] !== "products") return `collection:${parts[1].toLowerCase().slice(0, 80)}`;
  if (parts[0] === "products" || parts[2] === "products") return "product";
  if (parts[0] === "search") return "search";
  return "other";
}

/** What sent the shopper, from the referring host alone. */
export function sourceFor(host: string | undefined | null) {
  const h = (host ?? "").toLowerCase();
  if (!h) return "direct";
  if (/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex)\./.test(h)) return "search";
  if (/(^|\.)(instagram|facebook|fb|tiktok|pinterest|t\.co|twitter|x|snapchat|reddit|youtube|threads)\.(com|net|co)$/.test(h) || h === "t.co" || h === "l.instagram.com") return "social";
  if (/mail|klaviyo|omnisend|mailchimp|attentive|outlook|yahoo\.mail/.test(h)) return "email";
  return "other";
}

type VariantRow = { num: string; product_id: string; color: string; price: string | null };

/** Adds a batch of a shopper's events to their current visit, starting one if they have been away 30 minutes. */
export async function recordVisit(
  brandId: string,
  regionCode: string | null,
  sid: string,
  events: StorefrontEvents["events"],
  options: { now?: Date } = {},
  db?: Queryable,
) {
  const now = options.now ?? new Date();
  const brand = await queryOne<{ visitor_salt: string }>(`select visitor_salt from brands where id = $1`, [brandId], db);
  if (!brand) return null;
  const shopper = shopperKey(brand.visitor_salt, sid);
  const page = events.find((e) => e.t === "page");
  const items = events.filter((e): e is ItemEvent => e.t === "view" || e.t === "add" || e.t === "purchase");

  const numbers = [...new Set(items.map((e) => variantNumber(e.v)).filter((n): n is string => !!n))];
  const variants = numbers.length
    ? await query<VariantRow>(
        `select regexp_replace(shopify_id, '^.*/', '') as num, product_id, coalesce(color, '') as color, price
           from variants where brand_id = $1 and shopify_id = any($2::text[])`,
        [brandId, numbers.map((n) => `gid://shopify/ProductVariant/${n}`)],
        db,
      )
    : [];
  const byNumber = new Map(variants.map((v) => [v.num, v]));
  const rows = items
    .map((e) => ({ e, v: byNumber.get(variantNumber(e.v) ?? "") }))
    .filter((x): x is { e: ItemEvent; v: VariantRow } => !!x.v)
    .map(({ e, v }) => ({ kind: e.t, product_id: v.product_id, color: v.color, qty: e.q ?? 1, price: Number(v.price ?? 0) }));
  if (!rows.length && !page) return null;

  let visit = await queryOne<{ id: string }>(
    `select id from shopper_visits where brand_id = $1 and shopper = $2 and last_at > $3::timestamptz - interval '30 minutes'
      order by last_at desc limit 1`,
    [brandId, shopper, now],
    db,
  );
  if (!visit) {
    const before = await queryOne(`select 1 from shopper_visits where brand_id = $1 and shopper = $2 limit 1`, [brandId, shopper], db);
    visit = await queryOne<{ id: string }>(
      `insert into shopper_visits (brand_id, shopper, arm, region_code, started_at, last_at, landing, source, return_visit)
       values ($1, $2, $3, $4, $5, $5, $6, $7, $8) returning id`,
      [brandId, shopper, armFor(shopper), regionCode, now, page ? landingFor(page.p) : null, page ? sourceFor(page.r) : null, !!before],
      db,
    );
  }
  if (rows.length) {
    await query(
      `insert into visit_events (visit_id, brand_id, at, kind, product_id, color, qty)
       select $1, $2, $3, r.kind, r.product_id, r.color, r.qty from jsonb_to_recordset($4::jsonb) as r(kind text, product_id uuid, color text, qty int)`,
      [visit!.id, brandId, now, JSON.stringify(rows)],
      db,
    );
  }
  const firstView = rows.find((r) => r.kind === "view");
  await query(
    `update shopper_visits set last_at = greatest(last_at, $2), views = views + $3, adds = adds + $4,
            purchased = purchased or $5, revenue = revenue + $6,
            first_product_id = coalesce(first_product_id, $7::uuid), first_color = coalesce(first_color, $8::text),
            landing = coalesce(landing, $9::text), source = coalesce(source, $10::text)
      where id = $1`,
    [
      visit!.id,
      now,
      rows.filter((r) => r.kind === "view").length,
      rows.filter((r) => r.kind === "add").reduce((s, r) => s + r.qty, 0),
      rows.some((r) => r.kind === "purchase"),
      Math.round(rows.filter((r) => r.kind === "purchase").reduce((s, r) => s + r.qty * r.price, 0) * 100) / 100,
      firstView?.product_id ?? null,
      firstView?.color ?? null,
      page ? landingFor(page.p) : null,
      page ? sourceFor(page.r) : null,
    ],
    db,
  );
  return { visitId: visit!.id, arm: armFor(shopper), events: rows.length };
}

/** Deletes visits older than 30 days; run nightly. */
export async function purgeOldVisits(db?: Queryable) {
  const rows = await query(`delete from shopper_visits where last_at < now() - interval '${KEEP_DAYS} days' returning id`, [], db);
  return rows.length;
}

// --- Patterns -------------------------------------------------------------------

/** Normal CDF via the Abramowitz–Stegun erf approximation. */
function phi(z: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Two-sided p-value for a difference between two rates. */
export function twoProportionP(x1: number, n1: number, x2: number, n2: number) {
  if (!n1 || !n2) return null;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return null;
  const z = (x1 / n1 - x2 / n2) / se;
  return 2 * (1 - phi(Math.abs(z)));
}

export const FIRST_LOOK_SHRINK = 200;

export type Pair = { viewed: string; bought: string; together: number; viewers: number; lift: number };

/** "Viewed this, bought that": visits that viewed A and bought a different style B, against how often B is bought anyway. */
export async function viewedThenBought(brandId: string, since: Date, options: { minTogether?: number } = {}, db?: Queryable): Promise<Pair[]> {
  const rows = await query<{ viewed: string; bought: string; together: number; viewers: number; buyers: number; visits: number }>(
    `with v as (select distinct visit_id, product_id from visit_events where brand_id = $1 and kind = 'view' and at >= $2),
          b as (select distinct visit_id, product_id from visit_events where brand_id = $1 and kind = 'purchase' and at >= $2),
          n as (select count(*)::int as visits from shopper_visits where brand_id = $1 and started_at >= $2),
          viewers as (select product_id, count(*)::int as viewers from v group by 1),
          buyers as (select product_id, count(*)::int as buyers from b group by 1)
     select v.product_id as viewed, b.product_id as bought, count(*)::int as together,
            max(vw.viewers) as viewers, max(bu.buyers) as buyers, max(n.visits) as visits
       from v join b on b.visit_id = v.visit_id and b.product_id <> v.product_id
       join viewers vw on vw.product_id = v.product_id
       join buyers bu on bu.product_id = b.product_id
       cross join n
      group by 1, 2
     having count(*) >= $3`,
    [brandId, since, options.minTogether ?? 5],
    db,
  );
  return rows
    .map((r) => ({ viewed: r.viewed, bought: r.bought, together: r.together, viewers: r.viewers, lift: r.visits && r.buyers ? r.together / r.viewers / (r.buyers / r.visits) : 0 }))
    .sort((p, q) => q.lift * Math.sqrt(q.together) - p.lift * Math.sqrt(p.together));
}

export type SitePatterns = Awaited<ReturnType<typeof sitePatterns>>;

/** What anonymous visits show over the last `days`: who buys, what they looked at first, and what goes with what. */
export async function sitePatterns(brandId: string, now = new Date(), days = 14, db?: Queryable) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const [arms, returning, sources, landings, firstLooks, pairs, depth] = await Promise.all([
    query<{ arm: string; visits: number; purchases: number; revenue: string }>(
      `select arm, count(*)::int as visits, count(*) filter (where purchased)::int as purchases, coalesce(sum(revenue), 0) as revenue
         from shopper_visits where brand_id = $1 and started_at >= $2 group by arm`,
      [brandId, since],
      db,
    ),
    query<{ return_visit: boolean; visits: number; purchases: number }>(
      `select return_visit, count(*)::int as visits, count(*) filter (where purchased)::int as purchases
         from shopper_visits where brand_id = $1 and started_at >= $2 group by 1`,
      [brandId, since],
      db,
    ),
    query<{ source: string; visits: number; purchases: number }>(
      `select coalesce(source, 'direct') as source, count(*)::int as visits, count(*) filter (where purchased)::int as purchases
         from shopper_visits where brand_id = $1 and started_at >= $2 group by 1 order by 2 desc`,
      [brandId, since],
      db,
    ),
    query<{ landing: string; visits: number; purchases: number }>(
      `select coalesce(landing, 'other') as landing, count(*)::int as visits, count(*) filter (where purchased)::int as purchases
         from shopper_visits where brand_id = $1 and started_at >= $2 group by 1 order by 2 desc limit 10`,
      [brandId, since],
      db,
    ),
    query<{ product_id: string; color: string | null; title: string; category: string | null; image_url: string | null; visits: number; purchases: number }>(
      `select s.first_product_id as product_id, min(s.first_color) as color, p.title, p.category, p.image_url,
              count(*)::int as visits, count(*) filter (where s.purchased)::int as purchases
         from shopper_visits s join products p on p.id = s.first_product_id
        where s.brand_id = $1 and s.started_at >= $2
        group by 1, 3, 4, 5`,
      [brandId, since],
      db,
    ),
    viewedThenBought(brandId, since, { minTogether: 10 }, db),
    queryOne<{ median: string | null }>(
      `select percentile_cont(0.5) within group (order by styles) as median
         from (select s.id, count(distinct e.product_id) filter (where e.kind = 'view') as styles
                 from shopper_visits s join visit_events e on e.visit_id = s.id
                where s.brand_id = $1 and s.started_at >= $2 and s.purchased group by s.id) x`,
      [brandId, since],
      db,
    ),
  ]);

  const total = arms.reduce((a, r) => ({ visits: a.visits + r.visits, purchases: a.purchases + r.purchases, revenue: a.revenue + Number(r.revenue) }), { visits: 0, purchases: 0, revenue: 0 });
  const rate = total.visits ? total.purchases / total.visits : 0;
  const arm = (name: string) => {
    const r = arms.find((a) => a.arm === name);
    return { visits: r?.visits ?? 0, purchases: r?.purchases ?? 0, revenue: Number(r?.revenue ?? 0) };
  };
  const ruled = arm("ruled");
  const holdout = arm("holdout");

  const products = await query<{ id: string; title: string; color: string | null; image_url: string | null; category: string | null }>(
    `select p.id, p.title, (select color from variants where product_id = p.id and color is not null limit 1) as color, p.image_url, p.category
       from products p where p.id = any($1::uuid[])`,
    [[...new Set(pairs.slice(0, 12).flatMap((p) => [p.viewed, p.bought]))]],
    db,
  );
  const product = new Map(products.map((p) => [p.id, p]));

  return {
    days,
    total,
    rate,
    ruled,
    holdout,
    pValue: twoProportionP(ruled.purchases, ruled.visits, holdout.purchases, holdout.visits),
    returning: {
      new: returning.find((r) => !r.return_visit) ?? { visits: 0, purchases: 0 },
      back: returning.find((r) => r.return_visit) ?? { visits: 0, purchases: 0 },
    },
    sources,
    landings,
    medianStylesBeforeBuying: depth?.median === null || depth?.median === undefined ? null : Number(depth.median),
    firstLooks: firstLooks
      .map((f) => {
        const shrunk = (f.purchases + FIRST_LOOK_SHRINK * rate) / (f.visits + FIRST_LOOK_SHRINK);
        return { productId: f.product_id, title: f.title, color: f.color, category: f.category, imageUrl: f.image_url, visits: f.visits, purchases: f.purchases, lift: rate ? shrunk / rate : 1 };
      })
      .sort((p, q) => q.lift - p.lift),
    pairs: pairs.slice(0, 8).map((p) => ({ ...p, viewedProduct: product.get(p.viewed) ?? null, boughtProduct: product.get(p.bought) ?? null })),
  };
}

// --- The site, per shopper -----------------------------------------------------------

export type ShopperContext = { viewed: string[]; bought: Set<string>; categories: string[] };

/** What this browser has looked at and bought in the last 30 days, newest first. */
export async function shopperContext(brandId: string, shopper: string, db?: Queryable): Promise<ShopperContext> {
  const rows = await query<{ product_id: string; kind: string; category: string | null; last: Date }>(
    `select e.product_id, e.kind, p.category, max(e.at) as last
       from visit_events e join shopper_visits s on s.id = e.visit_id join products p on p.id = e.product_id
      where s.brand_id = $1 and s.shopper = $2 and e.at > now() - interval '${KEEP_DAYS} days'
      group by 1, 2, 3 order by last desc`,
    [brandId, shopper],
    db,
  );
  const viewed = [...new Set(rows.filter((r) => r.kind === "view").map((r) => r.product_id))].slice(0, 12);
  const counts = new Map<string, number>();
  for (const r of rows) if (r.kind === "view" && r.category) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
  return {
    viewed,
    bought: new Set(rows.filter((r) => r.kind === "purchase").map((r) => r.product_id)),
    categories: [...counts.entries()].sort((p, q) => q[1] - p[1]).slice(0, 2).map(([c]) => c),
  };
}

const pairCache = new Map<string, { at: number; pairs: Map<string, Map<string, number>> }>();

/** Pair lifts by viewed style, from the last 30 days, cached for ten minutes. */
export async function pairLifts(brandId: string, db?: Queryable) {
  const hit = pairCache.get(brandId);
  if (hit && Date.now() - hit.at < 600_000) return hit.pairs;
  const pairs = await viewedThenBought(brandId, new Date(Date.now() - KEEP_DAYS * 86_400_000), { minTogether: 3 }, db);
  const map = new Map<string, Map<string, number>>();
  for (const p of pairs) {
    if (p.lift < 1.5) continue;
    const m = map.get(p.viewed) ?? new Map<string, number>();
    m.set(p.bought, p.lift);
    map.set(p.viewed, m);
  }
  pairCache.set(brandId, { at: Date.now(), pairs: map });
  return map;
}

/**
 * The region's order, adjusted for one shopper: styles that shoppers who
 * viewed the same things went on to buy come up most, then their favourite
 * categories and what they looked at but didn't buy. What they bought in the
 * last 30 days drops out.
 */
export function personalise(cards: RankedItem[], ctx: ShopperContext, pairs: Map<string, Map<string, number>>) {
  if (!ctx.viewed.length) return cards;
  const n = Math.max(1, cards.length);
  return cards
    .filter((c) => !ctx.bought.has(c.item.productId))
    .map((c, i) => {
      let partner = 0;
      for (const v of ctx.viewed) partner = Math.max(partner, pairs.get(v)?.get(c.item.productId) ?? 0);
      const pairBonus = partner ? 0.6 * Math.min(1, (partner - 1) / 3) : 0;
      const categoryBonus = c.item.category && ctx.categories.includes(c.item.category) ? 0.25 : 0;
      const viewedBonus = ctx.viewed.includes(c.item.productId) ? 0.15 : 0;
      const badge = !c.badge && pairBonus > 0 ? "Goes with what you viewed" : c.badge;
      return { card: { ...c, badge }, score: 1 - i / n + pairBonus + categoryBonus + viewedBonus };
    })
    .sort((p, q) => q.score - p.score)
    .map((x) => x.card);
}
