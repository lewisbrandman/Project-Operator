import { withTransaction, queryOne } from "../db";
import { decryptSecret, encryptSecret } from "../crypto";
import { refreshAccessToken, type TokenSet } from "./oauth";

export type ShopRecord = { id: string; brandId: string; domain: string };

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export async function saveTokens(shopId: string, tokens: TokenSet, db?: Parameters<typeof queryOne>[2]) {
  await queryOne(
    `update shops set access_token_enc = $2, access_token_expires_at = $3,
            refresh_token_enc = $4, refresh_token_expires_at = $5, scopes = $6
      where id = $1`,
    [
      shopId,
      encryptSecret(tokens.accessToken),
      tokens.accessTokenExpiresAt,
      tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
      tokens.refreshTokenExpiresAt,
      tokens.scope,
    ],
    db,
  );
}

export async function activeShopForBrand(brandId: string): Promise<ShopRecord | undefined> {
  const row = await queryOne<{ id: string; brand_id: string; shop_domain: string }>(
    `select id, brand_id, shop_domain from shops
      where brand_id = $1 and uninstalled_at is null and access_token_enc is not null
      order by installed_at desc limit 1`,
    [brandId],
  );
  return row ? { id: row.id, brandId: row.brand_id, domain: row.shop_domain } : undefined;
}

/**
 * A valid access token for the shop, refreshing it first when it expires
 * within five minutes. Refreshes are serialised per shop with a row lock, and
 * the new token pair is stored in the same transaction, as Shopify asks.
 */
export async function getAccessToken(shop: ShopRecord): Promise<string> {
  return withTransaction(async (client) => {
    const row = await queryOne<{
      access_token_enc: string | null;
      access_token_expires_at: Date | null;
      refresh_token_enc: string | null;
    }>(
      `select access_token_enc, access_token_expires_at, refresh_token_enc from shops where id = $1 for update`,
      [shop.id],
      client,
    );
    if (!row?.access_token_enc) throw new Error(`Shop ${shop.domain} has no access token; reinstall the app`);
    const expiresAt = row.access_token_expires_at?.getTime();
    const fresh = expiresAt === undefined || expiresAt - Date.now() > REFRESH_MARGIN_MS;
    if (fresh) return decryptSecret(row.access_token_enc);
    if (!row.refresh_token_enc) throw new Error(`Shop ${shop.domain} token expired and has no refresh token`);
    const tokens = await refreshAccessToken(shop.domain, decryptSecret(row.refresh_token_enc));
    await saveTokens(shop.id, tokens, client);
    return tokens.accessToken;
  });
}
