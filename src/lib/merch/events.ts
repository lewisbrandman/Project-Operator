import { z } from "zod";
import { query, type Queryable } from "../db";

/**
 * Storefront events from the Operator web pixel, counted into hourly
 * engagement buckets. Only counts are kept: no client id, IP address or
 * anything else about the shopper. The region is where the request came from.
 */

export const MAX_EVENTS = 100;

const ItemEvent = z.object({
  /** impression: seen in a collection; view: product page; add: added to cart; purchase: bought. */
  t: z.enum(["impression", "view", "add", "purchase"]),
  /** The variant, as a Shopify GID or its number. */
  v: z.string().min(1).max(80),
  q: z.number().int().min(1).max(50).optional(),
});
/** A page the shopper opened: its path, and the host of the page that sent them, if any. */
const PageEvent = z.object({
  t: z.literal("page"),
  p: z.string().max(300),
  r: z.string().max(120).optional(),
});
export type ItemEvent = z.infer<typeof ItemEvent>;
export type PageEvent = z.infer<typeof PageEvent>;

export const StorefrontEvents = z.object({
  shop: z.string().min(3).max(255),
  /** Shopify's browser id, sent only for shoppers who allow analytics. Operator keeps only a salted hash of it. */
  sid: z
    .string()
    .min(8)
    .max(80)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional(),
  events: z.array(z.union([ItemEvent, PageEvent])).max(MAX_EVENTS),
});
export type StorefrontEvents = z.infer<typeof StorefrontEvents>;

/** "gid://shopify/ProductVariant/123" or "123" → "123". */
export function variantNumber(id: string): string | null {
  const m = /(?:^|\/)(\d{1,20})$/.exec(id.trim());
  return m ? m[1]! : null;
}

const COLUMN = { impression: "impressions", view: "views", add: "adds", purchase: "purchases" } as const;

/** Adds one batch of events to this hour's buckets. Unknown variants are skipped. Returns how many events counted. */
export async function recordStorefrontEvents(
  brandId: string,
  regionCode: string | null,
  all: StorefrontEvents["events"],
  options: { now?: Date } = {},
  db?: Queryable,
): Promise<number> {
  const events = all.filter((e): e is ItemEvent => e.t !== "page");
  const numbers = [...new Set(events.map((e) => variantNumber(e.v)).filter((n): n is string => !!n))];
  if (!numbers.length) return 0;
  const variants = await query<{ num: string; product_id: string; color: string }>(
    `select regexp_replace(shopify_id, '^.*/', '') as num, product_id, coalesce(color, '') as color
       from variants
      where brand_id = $1 and shopify_id = any($2::text[])`,
    [brandId, numbers.map((n) => `gid://shopify/ProductVariant/${n}`)],
    db,
  );
  const byNumber = new Map(variants.map((v) => [v.num, v]));

  type Row = { product_id: string; color: string; impressions: number; views: number; adds: number; purchases: number };
  const rows = new Map<string, Row>();
  let counted = 0;
  for (const e of events) {
    const v = byNumber.get(variantNumber(e.v) ?? "");
    if (!v) continue;
    const key = `${v.product_id}|${v.color}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { product_id: v.product_id, color: v.color, impressions: 0, views: 0, adds: 0, purchases: 0 }));
    // An impression or a view is one look; adds and purchases count units.
    row[COLUMN[e.t]] += e.t === "add" || e.t === "purchase" ? (e.q ?? 1) : 1;
    counted += 1;
  }
  if (!rows.size) return 0;

  await query(
    `insert into engagement_buckets (brand_id, product_id, color, region_code, hour, source, impressions, views, adds, purchases)
     select $1, r.product_id, r.color, $2::text, date_trunc('hour', $3::timestamptz), 'pixel', r.impressions, r.views, r.adds, r.purchases
       from jsonb_to_recordset($4::jsonb) as r(product_id uuid, color text, impressions int, views int, adds int, purchases int)
     on conflict (brand_id, product_id, color, coalesce(region_code, '*'), hour, source) do update
        set impressions = engagement_buckets.impressions + excluded.impressions,
            views = engagement_buckets.views + excluded.views,
            adds = engagement_buckets.adds + excluded.adds,
            purchases = engagement_buckets.purchases + excluded.purchases`,
    [brandId, regionCode, options.now ?? new Date(), JSON.stringify([...rows.values()])],
    db,
  );
  return counted;
}
