import { hmacSha256, safeEqual } from "../crypto";
import { requireEnv } from "../env";
import { isValidShopDomain, scopes } from "./config";

/**
 * Shopify authorization code grant for a standalone (non-embedded) app.
 * Operator asks for an expiring offline token: a one-hour access token plus a
 * 90-day refresh token that rotates on every refresh.
 */

export type TokenSet = {
  accessToken: string;
  scope: string;
  /** Null when Shopify issued a non-expiring token. */
  accessTokenExpiresAt: Date | null;
  refreshToken: string | null;
  refreshTokenExpiresAt: Date | null;
};

export function buildAuthorizeUrl(shop: string, state: string, redirectUri: string): string {
  if (!isValidShopDomain(shop)) throw new Error(`Invalid shop domain: ${shop}`);
  const params = new URLSearchParams({
    client_id: requireEnv("SHOPIFY_API_KEY"),
    scope: scopes(),
    redirect_uri: redirectUri,
    state,
  });
  return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
}

/**
 * Verifies the hmac Shopify adds to the OAuth callback: every query parameter
 * except hmac (and the legacy signature), sorted by key, joined as k=v with &,
 * signed with the app's client secret.
 */
export function verifyCallbackHmac(params: URLSearchParams, secret = requireEnv("SHOPIFY_API_SECRET")): boolean {
  const hmac = params.get("hmac");
  if (!hmac) return false;
  const message = [...params.entries()]
    .filter(([k]) => k !== "hmac" && k !== "signature")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  return safeEqual(hmacSha256(secret, message, "hex"), hmac.toLowerCase());
}

type TokenResponse = {
  access_token: string;
  scope: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
};

function toTokenSet(body: TokenResponse, now = Date.now()): TokenSet {
  return {
    accessToken: body.access_token,
    scope: body.scope,
    accessTokenExpiresAt: body.expires_in ? new Date(now + body.expires_in * 1000) : null,
    refreshToken: body.refresh_token ?? null,
    refreshTokenExpiresAt: body.refresh_token_expires_in ? new Date(now + body.refresh_token_expires_in * 1000) : null,
  };
}

async function postToken(shop: string, body: Record<string, string>): Promise<TokenSet> {
  if (!isValidShopDomain(shop)) throw new Error(`Invalid shop domain: ${shop}`);
  const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Shopify token request failed for ${shop}: HTTP ${response.status}`);
  }
  return toTokenSet((await response.json()) as TokenResponse);
}

export function exchangeCodeForToken(shop: string, code: string): Promise<TokenSet> {
  return postToken(shop, {
    client_id: requireEnv("SHOPIFY_API_KEY"),
    client_secret: requireEnv("SHOPIFY_API_SECRET"),
    code,
    expiring: "1",
  });
}

export function refreshAccessToken(shop: string, refreshToken: string): Promise<TokenSet> {
  return postToken(shop, {
    client_id: requireEnv("SHOPIFY_API_KEY"),
    client_secret: requireEnv("SHOPIFY_API_SECRET"),
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}
