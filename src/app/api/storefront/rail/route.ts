import { NextResponse, type NextRequest } from "next/server";
import { queryOne } from "@/lib/db";
import { armFor, pairLifts, personalise, shopperContext, shopperKey } from "@/lib/marketing/visits";
import { rankForBrand } from "@/lib/merch/load";
import { railFrom } from "@/lib/merch/rank";
import type { Ranking, RankedItem } from "@/lib/merch/types";
import { railPayload, shopperRegion } from "@/lib/merch/storefront";
import { normalizeShopDomain } from "@/lib/shopify/config";

/**
 * The storefront's product rail: the region's order for one shopper, called
 * by the Operator theme block. Public and read-only. It returns product
 * handles and badges only, never sales counts or stock.
 *
 * With a browser id (sid, set by the Operator pixel for shoppers who allow
 * analytics), the order is adjusted to what that browser looked at, except
 * for one shopper in ten, who sees the region's order so the effect shows.
 */

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; ranking: Ranking; cards: RankedItem[] }>();
const SID = /^[A-Za-z0-9._:-]{8,80}$/;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const shop = normalizeShopDomain(params.get("shop") ?? "");
  if (!shop) return NextResponse.json({ error: "shop is required" }, { status: 400, headers: CORS });
  const brand = await queryOne<{ brand_id: string }>(`select brand_id from shops where shop_domain = $1 and uninstalled_at is null`, [shop]);
  if (!brand) return NextResponse.json({ error: "Unknown shop" }, { status: 404, headers: CORS });

  const count = Math.min(24, Math.max(1, Number(params.get("count")) || 12));
  const category = params.get("category")?.trim() || null;
  const regionCode = shopperRegion(request.headers, params);
  const key = `${brand.brand_id}|${regionCode}|${category}`;

  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    const { ranking } = await rankForBrand(brand.brand_id, { regionCode, category });
    // Twice what one rail shows, so a shopper's own order has room to draw from.
    hit = { at: Date.now(), ranking, cards: railFrom(ranking, 48) };
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    cache.set(key, hit);
  }

  let cards = hit.cards;
  const sid = params.get("sid") ?? "";
  if (SID.test(sid)) {
    const salt = await queryOne<{ visitor_salt: string }>(`select visitor_salt from brands where id = $1`, [brand.brand_id]);
    const shopper = salt ? shopperKey(salt.visitor_salt, sid) : null;
    if (shopper && armFor(shopper) === "ruled") {
      const [ctx, pairs] = await Promise.all([shopperContext(brand.brand_id, shopper), pairLifts(brand.brand_id)]);
      cards = personalise(cards, ctx, pairs);
    }
  }
  return NextResponse.json(railPayload(hit.ranking, cards.slice(0, count)), {
    headers: { ...CORS, "Cache-Control": "private, max-age=30", Vary: "Origin" },
  });
}
