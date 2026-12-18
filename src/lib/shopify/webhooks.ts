import { hmacSha256, safeEqual } from "../crypto";
import { env, requireEnv } from "../env";
import { adminGraphql, assertNoUserErrors } from "./client";
import type { ShopRecord } from "./tokens";

/** Shopify signs the raw request body with the app's client secret, base64 encoded. */
export function verifyWebhookHmac(rawBody: string | Buffer, header: string | null, secret = requireEnv("SHOPIFY_API_SECRET")) {
  if (!header) return false;
  return safeEqual(hmacSha256(secret, rawBody, "base64"), header);
}

export const WEBHOOK_TOPICS = ["APP_UNINSTALLED", "BULK_OPERATIONS_FINISH", "INVENTORY_LEVELS_UPDATE", "ORDERS_CREATE"] as const;

const CREATE = `
  mutation webhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
      webhookSubscription { id topic }
      userErrors { field message }
    }
  }`;

export async function registerWebhooks(shop: ShopRecord) {
  const uri = `${env().APP_URL}/api/webhooks/shopify`;
  for (const topic of WEBHOOK_TOPICS) {
    const data = await adminGraphql<{
      webhookSubscriptionCreate: { userErrors: { field: string[] | null; message: string }[] };
    }>(shop, CREATE, { topic, webhookSubscription: { uri } });
    const errors = data.webhookSubscriptionCreate.userErrors.filter((e) => !/already been taken/i.test(e.message));
    assertNoUserErrors({ userErrors: errors }, `Registering ${topic}`);
  }
}
