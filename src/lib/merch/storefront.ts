import { regionCode } from "./regions";
import type { RankedItem, Ranking } from "./types";

const CODE = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;

/**
 * Where a shopper is browsing from, as "CA-ON" or "CA". An explicit region
 * (for previews) wins, then the host's geo headers (Vercel, then Cloudflare),
 * then the country the theme reports for the shopper's market.
 */
export function shopperRegion(headers: Headers, params: URLSearchParams): string | null {
  const explicit = params.get("region")?.toUpperCase() ?? "";
  if (CODE.test(explicit)) return explicit;
  const vercel = regionCode(headers.get("x-vercel-ip-country"), headers.get("x-vercel-ip-country-region"));
  if (vercel) return vercel;
  const cf = headers.get("cf-ipcountry");
  if (cf && cf !== "XX" && cf !== "T1") {
    const code = regionCode(cf, headers.get("cf-region-code"));
    if (code) return code;
  }
  return regionCode(params.get("country"));
}

export type RailCard = {
  position: number;
  handle: string;
  title: string;
  color: string | null;
  variantId: string | null;
  price: number | null;
  imageUrl: string | null;
  badge: string | null;
};

/** What the storefront may see: no sales counts, no stock, no reasons. */
export function railPayload(ranking: Ranking, cards: RankedItem[]) {
  return {
    region: ranking.region ? { code: ranking.region.code, name: ranking.region.name } : null,
    generatedAt: ranking.generatedAt.toISOString(),
    items: cards
      .filter((r) => r.item.handle)
      .map(
        (r, i): RailCard => ({
          position: i + 1,
          handle: r.item.handle!,
          title: r.item.title,
          color: r.item.color || null,
          variantId: r.item.variantGid?.split("/").pop() ?? null,
          price: r.item.price,
          imageUrl: r.item.imageUrl,
          badge: r.badge,
        }),
      ),
  };
}
