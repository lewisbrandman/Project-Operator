"use server";

import { cleanTags } from "@/lib/tags";
import { safeUrl } from "@/lib/directory";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { loadPolicy, savePolicy } from "@/lib/allocation/load";
import { GRADES, type Grade } from "@/lib/allocation/types";
import { query } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { normalizeShopDomain } from "@/lib/shopify/config";
import { activeShopForBrand } from "@/lib/shopify/tokens";
import { logoDataUrl } from "@/lib/brands";

async function requireAdmin() {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only owners and admins can change settings");
  return session;
}

export async function connectShop(formData: FormData) {
  const session = await requireAdmin();
  if (session.isDemoBrand) redirect("/settings?error=demo_brand");
  const shop = normalizeShopDomain(String(formData.get("shop") ?? ""));
  if (!shop) redirect("/settings?error=invalid_shop");
  redirect(`/api/shopify/install?shop=${encodeURIComponent(shop)}`);
}

export async function syncNow() {
  const session = await requireAdmin();
  const shop = await activeShopForBrand(session.brandId);
  if (!shop) redirect("/settings?error=not_connected");
  await enqueueJob("shopify.sync", { shopId: shop.id }, { brandId: session.brandId });
  await audit({ brandId: session.brandId, actor: session.userId, action: "shopify.sync.requested", subject: shop.domain });
  redirect("/settings?sync=queued");
}

export async function updateLocation(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("locationId"));
  const kind = String(formData.get("kind"));
  const gradeValue = String(formData.get("grade") ?? "");
  if (!["store", "warehouse", "online", "other"].includes(kind)) throw new Error("Unknown location kind");
  const locked = gradeValue !== "auto";
  const grade = locked && GRADES.includes(gradeValue as Grade) ? gradeValue : null;
  await query(
    `update locations set kind = $3, grade_locked = $4, grade = case when $4 then $5 else grade end
      where id = $1 and brand_id = $2`,
    [id, session.brandId, kind, locked, grade],
  );
  await audit({ brandId: session.brandId, actor: session.userId, action: "location.updated", subject: id, details: { kind, grade: gradeValue } });
  revalidatePath("/settings");
}

export async function updatePolicy(formData: FormData) {
  const session = await requireAdmin();
  const policy = await loadPolicy(session.brandId);
  const n = (name: string, min: number, max: number) => {
    const value = Number(formData.get(name));
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
    return value;
  };
  for (const g of GRADES) {
    policy.cover[g] = {
      minWeeks: n(`minWeeks_${g}`, 0, 52),
      maxWeeks: Math.max(n(`maxWeeks_${g}`, 0, 52), n(`minWeeks_${g}`, 0, 52)),
      minDisplay: Math.round(n(`minDisplay_${g}`, 0, 50)),
    };
    policy.firstAllocation.unitsPerOption[g] = Math.round(n(`firstUnits_${g}`, 0, 500));
  }
  policy.supply.webReserveWeeks = n("webReserveWeeks", 0, 26);
  policy.firstAllocation.holdbackShare = n("holdbackPct", 0, 100) / 100;
  policy.review.largeMoveUnits = Math.round(n("largeMoveUnits", 1, 10000));
  await savePolicy(session.brandId, policy);
  await audit({ brandId: session.brandId, actor: session.userId, action: "allocation.policy.updated", details: { policy } });
  revalidatePath("/settings");
  redirect("/settings?saved=1");
}

export async function saveLogo(formData: FormData) {
  const session = await requireAdmin();
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) redirect("/settings?error=logo_empty#brand");
  const result = logoDataUrl(file.type, new Uint8Array(await file.arrayBuffer()));
  if ("error" in result) redirect(`/settings?error=logo_${result.error}#brand`);
  await query(`update brands set logo = $2 where id = $1`, [session.brandId, result.url]);
  await audit({ brandId: session.brandId, actor: session.userId, action: "brand.logo.updated", details: { type: file.type, bytes: file.size } });
  revalidatePath("/", "layout");
  redirect("/settings#brand");
}

export async function saveProfile(formData: FormData) {
  const session = await requireAdmin();
  const tags = cleanTags(formData.getAll("tags").map(String));
  const country = String(formData.get("country") ?? "").trim().toUpperCase();
  const site = String(formData.get("site_url") ?? "").trim();
  const siteUrl = site ? safeUrl(/^https?:\/\//i.test(site) ? site : `https://${site}`) : null;
  if (site && !siteUrl) redirect("/settings?error=site_url#profile");
  await query(`update brands set tags = $2, country = $3, site_url = $4 where id = $1`, [
    session.brandId,
    tags,
    /^[A-Z]{2}$/.test(country) ? country : null,
    siteUrl ? siteUrl.replace(/\/+$/, "") : null,
  ]);
  await audit({ brandId: session.brandId, actor: session.userId, action: "brand.profile.updated", details: { tags, country } });
  revalidatePath("/", "layout");
  redirect("/settings?profile=1#profile");
}

export async function removeLogo() {
  const session = await requireAdmin();
  await query(`update brands set logo = null where id = $1`, [session.brandId]);
  await audit({ brandId: session.brandId, actor: session.userId, action: "brand.logo.removed" });
  revalidatePath("/", "layout");
  redirect("/settings#brand");
}
