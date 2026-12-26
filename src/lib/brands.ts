import { query, queryOne, type Queryable } from "./db";

export const LOGO_MAX_BYTES = 200_000;
export const LOGO_TYPES = ["image/svg+xml", "image/png", "image/jpeg", "image/webp"] as const;

/** A logo file as a data URL, or the reason it can't be used. */
export function logoDataUrl(type: string, bytes: Uint8Array): { url: string } | { error: string } {
  if (!LOGO_TYPES.includes(type as (typeof LOGO_TYPES)[number])) return { error: "type" };
  if (bytes.byteLength === 0) return { error: "empty" };
  if (bytes.byteLength > LOGO_MAX_BYTES) return { error: "size" };
  if (type === "image/svg+xml" && !/<svg[\s>]/i.test(new TextDecoder().decode(bytes))) return { error: "type" };
  return { url: `data:${type};base64,${Buffer.from(bytes).toString("base64")}` };
}

export async function brandLogo(brandId: string): Promise<string | null> {
  const row = await queryOne<{ logo: string | null }>(`select logo from brands where id = $1`, [brandId]);
  return row?.logo ?? null;
}

export type MyBrand = { id: string; name: string; isDemo: boolean; logo: string | null; role: string };

/** Every brand the person belongs to; Operator's own team see every brand: the global view. */
export async function myBrands(userId: string): Promise<MyBrand[]> {
  const rows = await query<{ id: string; name: string; is_demo: boolean; logo: string | null; role: string }>(
    `select b.id, b.name, b.is_demo, b.logo, coalesce(m.role, 'staff') as role
       from brands b
       left join memberships m on m.brand_id = b.id and m.user_id = $1
      where m.user_id is not null or exists (select 1 from users u where u.id = $1 and u.is_staff)
      order by b.is_demo, b.name`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, isDemo: r.is_demo, logo: r.logo, role: r.role }));
}

/** The brand's own shop on the web: its site address, else its Shopify domain. No trailing slash. */
export async function storeUrl(brandId: string, db?: Queryable): Promise<string | null> {
  const row = await queryOne<{ site_url: string | null; shop_domain: string | null }>(
    `select b.site_url, (select s.shop_domain from shops s where s.brand_id = b.id and s.uninstalled_at is null order by s.installed_at desc limit 1) as shop_domain
       from brands b where b.id = $1`,
    [brandId],
    db,
  );
  const url = row?.site_url ?? (row?.shop_domain ? `https://${row.shop_domain}` : null);
  return url ? url.replace(/\/+$/, "") : null;
}

/** A product's page on the brand's shop, or null when either is unknown. */
export function productUrl(store: string | null, handle: string | null | undefined): string | null {
  return store && handle ? `${store}/products/${encodeURIComponent(handle)}` : null;
}
