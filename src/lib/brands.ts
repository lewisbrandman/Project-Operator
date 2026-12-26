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

/** Every brand the person belongs to: the global view. */
export async function myBrands(userId: string): Promise<MyBrand[]> {
  const rows = await query<{ id: string; name: string; is_demo: boolean; logo: string | null; role: string }>(
    `select b.id, b.name, b.is_demo, b.logo, m.role
       from memberships m join brands b on b.id = m.brand_id
      where m.user_id = $1 order by b.is_demo, b.name`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, isDemo: r.is_demo, logo: r.logo, role: r.role }));
}
