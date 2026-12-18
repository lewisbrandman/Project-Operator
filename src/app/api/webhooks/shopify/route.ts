import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { query, queryOne } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { verifyWebhookHmac } from "@/lib/shopify/webhooks";

/**
 * Receives every Shopify webhook. Verifies the signature against the raw
 * body, then hands the work to a job so Shopify gets its 200 quickly.
 */
export async function POST(request: NextRequest) {
  const raw = await request.text();
  if (!verifyWebhookHmac(raw, request.headers.get("x-shopify-hmac-sha256"))) {
    return new NextResponse("Invalid signature", { status: 401 });
  }
  const topic = request.headers.get("x-shopify-topic") ?? "";
  const shop = request.headers.get("x-shopify-shop-domain") ?? "";
  const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  const brand = await queryOne<{ brand_id: string }>(`select brand_id from shops where shop_domain = $1`, [shop]);

  // Mandatory privacy webhooks. Operator stores no customer names, emails, phones or addresses.
  if (topic === "customers/data_request" || topic === "customers/redact") {
    await audit({ brandId: brand?.brand_id ?? null, actor: "shopify", action: `privacy.${topic}`, subject: shop, details: { note: "No customer personal data held" } });
    return NextResponse.json({ ok: true });
  }
  if (topic === "shop/redact") {
    // Sent 48 hours after uninstall: remove the shop's credentials and connection.
    await query(`delete from shops where shop_domain = $1`, [shop]);
    await audit({ brandId: brand?.brand_id ?? null, actor: "shopify", action: "privacy.shop/redact", subject: shop });
    return NextResponse.json({ ok: true });
  }

  await enqueueJob(
    "shopify.webhook",
    { topic, shop, webhookId: request.headers.get("x-shopify-webhook-id"), body },
    { brandId: brand?.brand_id ?? null },
  );
  return NextResponse.json({ ok: true });
}
