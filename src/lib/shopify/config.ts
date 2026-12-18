import { env } from "../env";

export const apiVersion = () => env().SHOPIFY_API_VERSION;
export const scopes = () => env().SHOPIFY_SCOPES;

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** Accepts "brand", "brand.myshopify.com" or a full admin URL; returns the canonical domain or null. */
export function normalizeShopDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!value.includes(".")) value = `${value}.myshopify.com`;
  return SHOP_DOMAIN.test(value) ? value : null;
}

export function isValidShopDomain(value: string): boolean {
  return SHOP_DOMAIN.test(value);
}
