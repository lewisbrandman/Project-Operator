import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { queryOne } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { isValidShopDomain } from "@/lib/shopify/config";
import { exchangeCodeForToken, verifyCallbackHmac } from "@/lib/shopify/oauth";
import { saveTokens } from "@/lib/shopify/tokens";
import { registerWebhooks } from "@/lib/shopify/webhooks";
import { ensureWebPixel } from "@/lib/shopify/pixel";

/** Shopify redirects here after the merchant approves the install. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const shop = params.get("shop") ?? "";
  const code = params.get("code");
  const state = params.get("state") ?? "";
  const fail = (reason: string) => NextResponse.redirect(new URL(`/settings?error=${reason}`, request.url));

  if (!isValidShopDomain(shop) || !code || !verifyCallbackHmac(params)) return fail("invalid_callback");

  // The state is single use, ten minutes old at most, and tied to the shop the brand asked for.
  const pending = await queryOne<{ brand_id: string; shop_domain: string }>(
    `delete from oauth_states where state = $1 and created_at > now() - interval '10 minutes' returning brand_id, shop_domain`,
    [state],
  );
  if (!pending || pending.shop_domain !== shop) return fail("invalid_state");

  const tokens = await exchangeCodeForToken(shop, code);
  const shopRow = await queryOne<{ id: string; brand_id: string }>(
    `insert into shops (brand_id, shop_domain) values ($1, $2)
     on conflict (shop_domain) do update set uninstalled_at = null, installed_at = now()
     returning id, brand_id`,
    [pending.brand_id, shop],
  );
  if (!shopRow || shopRow.brand_id !== pending.brand_id) return fail("shop_belongs_to_another_brand");
  await saveTokens(shopRow.id, tokens);

  const record = { id: shopRow.id, brandId: shopRow.brand_id, domain: shop };
  await registerWebhooks(record);
  // Engagement counts are a bonus: a shop that hasn't granted the pixel scopes still installs.
  await ensureWebPixel(record).catch((e) => console.warn(`Operator pixel not turned on for ${shop}:`, e instanceof Error ? e.message : e));
  await enqueueJob("shopify.sync", { shopId: shopRow.id, full: true }, { brandId: shopRow.brand_id });
  await audit({ brandId: shopRow.brand_id, actor: "shopify", action: "shopify.installed", subject: shop, details: { scope: tokens.scope } });
  return NextResponse.redirect(new URL("/settings?connected=1", request.url));
}
