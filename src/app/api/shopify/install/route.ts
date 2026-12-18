import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { randomToken } from "@/lib/crypto";
import { query } from "@/lib/db";
import { env } from "@/lib/env";
import { normalizeShopDomain } from "@/lib/shopify/config";
import { buildAuthorizeUrl } from "@/lib/shopify/oauth";

/** Starts the Shopify install for the signed-in brand: /api/shopify/install?shop=brand.myshopify.com */
export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.redirect(new URL("/login", request.url));
  if (session.isDemoBrand) return NextResponse.redirect(new URL("/settings?error=demo_brand", request.url));
  if (session.role === "member") return NextResponse.json({ error: "Only owners and admins can connect Shopify" }, { status: 403 });

  const shop = normalizeShopDomain(request.nextUrl.searchParams.get("shop") ?? "");
  if (!shop) return NextResponse.redirect(new URL("/settings?error=invalid_shop", request.url));

  const state = randomToken(24);
  await query(`delete from oauth_states where created_at < now() - interval '1 hour'`);
  await query(`insert into oauth_states (state, brand_id, shop_domain) values ($1, $2, $3)`, [state, session.brandId, shop]);
  return NextResponse.redirect(buildAuthorizeUrl(shop, state, `${env().APP_URL}/api/shopify/callback`));
}
