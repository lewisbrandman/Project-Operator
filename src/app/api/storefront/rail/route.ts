import { NextResponse, type NextRequest } from "next/server";
import { queryOne } from "@/lib/db";
import { rankForBrand } from "@/lib/merch/load";
import { railFrom } from "@/lib/merch/rank";
import { railPayload, shopperRegion } from "@/lib/merch/storefront";
import { normalizeShopDomain } from "@/lib/shopify/config";

/**
 * The storefront's product rail: the region's order for one shopper, called
 * by the Operator theme block. Public and read-only. It returns product
 * handles and badges only, never sales counts or stock.
 */

const TTL_MS = 30_000;
const cache = new Map<string, { at: number; body: unknown }>();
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
  const key = `${brand.brand_id}|${regionCode}|${category}|${count}`;

  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    const { ranking } = await rankForBrand(brand.brand_id, { regionCode, category });
    hit = { at: Date.now(), body: railPayload(ranking, railFrom(ranking, count)) };
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    cache.set(key, hit);
  }
  return NextResponse.json(hit.body, {
    headers: { ...CORS, "Cache-Control": "private, max-age=30", Vary: "Origin" },
  });
}
