import { env } from "../env";
import { adminGraphql, assertNoUserErrors } from "./client";
import type { ShopRecord } from "./tokens";

/**
 * Turns on the Operator web pixel (extensions/operator-pixel) for a shop, or
 * updates its settings. Needs the write_pixels and read_customer_events scopes.
 * The pixel only runs for shoppers who allow analytics.
 */

type UserError = { field: string[] | null; message: string; code?: string | null };

const FIND = `query { webPixel { id settings } }`;
const CREATE = `
  mutation webPixelCreate($webPixel: WebPixelInput!) {
    webPixelCreate(webPixel: $webPixel) { webPixel { id } userErrors { field message code } }
  }`;
const UPDATE = `
  mutation webPixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
    webPixelUpdate(id: $id, webPixel: $webPixel) { webPixel { id } userErrors { field message code } }
  }`;

export function pixelSettings(shop: ShopRecord) {
  return { endpoint: `${env().APP_URL}/api/storefront/events`, shop: shop.domain };
}

export async function ensureWebPixel(shop: ShopRecord) {
  const settings = JSON.stringify(pixelSettings(shop));
  // webPixel answers with an error when the app has none yet.
  const existing = await adminGraphql<{ webPixel: { id: string } | null }>(shop, FIND).catch(() => null);
  if (existing?.webPixel?.id) {
    const data = await adminGraphql<{ webPixelUpdate: { userErrors: UserError[] } }>(shop, UPDATE, { id: existing.webPixel.id, webPixel: { settings } });
    assertNoUserErrors(data.webPixelUpdate, "Updating the Operator pixel");
    return existing.webPixel.id;
  }
  const data = await adminGraphql<{ webPixelCreate: { webPixel: { id: string } | null; userErrors: UserError[] } }>(shop, CREATE, { webPixel: { settings } });
  assertNoUserErrors(data.webPixelCreate, "Turning on the Operator pixel");
  return data.webPixelCreate.webPixel?.id ?? null;
}
