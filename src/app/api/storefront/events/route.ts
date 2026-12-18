import { NextResponse, type NextRequest } from "next/server";
import { queryOne } from "@/lib/db";
import { recordVisit } from "@/lib/marketing/visits";
import { recordStorefrontEvents, StorefrontEvents } from "@/lib/merch/events";
import { shopperRegion } from "@/lib/merch/storefront";
import { normalizeShopDomain } from "@/lib/shopify/config";

/**
 * Where the Operator web pixel sends what shoppers do with each style:
 * collection impressions, product views, adds to cart and purchases. Counts
 * go into hourly buckets by region. When the pixel sends a browser id (only
 * for shoppers who allow analytics), the events also join that shopper's
 * visit, under a salted hash of the id; visits are deleted after 30 days.
 *
 * The pixel posts text/plain JSON so browsers send it without a preflight.
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const MAX_BYTES = 32_000;
const PER_MINUTE = 120;

// A rough cap per sender, held in memory only and cleared every minute.
let windowStart = Date.now();
const counts = new Map<string, number>();
function allowed(sender: string) {
  if (Date.now() - windowStart > 60_000) {
    counts.clear();
    windowStart = Date.now();
  }
  const n = (counts.get(sender) ?? 0) + 1;
  counts.set(sender, n);
  return n <= PER_MINUTE;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(request: NextRequest) {
  const text = await request.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "Too large" }, { status: 413, headers: CORS });
  const sender = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!allowed(sender)) return NextResponse.json({ error: "Slow down" }, { status: 429, headers: CORS });

  let parsed;
  try {
    parsed = StorefrontEvents.safeParse(JSON.parse(text));
  } catch {
    return NextResponse.json({ error: "Not JSON" }, { status: 400, headers: CORS });
  }
  if (!parsed.success) return NextResponse.json({ error: "Bad events" }, { status: 400, headers: CORS });

  const shop = normalizeShopDomain(parsed.data.shop);
  const brand = shop ? await queryOne<{ brand_id: string }>(`select brand_id from shops where shop_domain = $1 and uninstalled_at is null`, [shop]) : null;
  if (!brand) return NextResponse.json({ error: "Unknown shop" }, { status: 404, headers: CORS });

  // Region from the host's geo headers only; a shopper can't set it.
  const region = shopperRegion(request.headers, new URLSearchParams());
  const counted = await recordStorefrontEvents(brand.brand_id, region, parsed.data.events);
  if (parsed.data.sid) {
    try {
      await recordVisit(brand.brand_id, region, parsed.data.sid, parsed.data.events);
    } catch (error) {
      console.error("visit not recorded", error);
    }
  }
  return NextResponse.json({ counted }, { headers: CORS });
}
