"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import { loadMerchPolicy, saveMerchPolicy } from "@/lib/merch/load";
import { RULE_IDS, type RuleId } from "@/lib/merch/rules";
import type { MerchPolicy, OverrideAction } from "@/lib/merch/types";

const ACTIONS: OverrideAction[] = ["pin", "push", "bury", "hide"];

/** Pin, push, bury or hide one style and colour, in one region or everywhere. */
export async function setOverride(formData: FormData) {
  const session = await requireSession();
  const productId = String(formData.get("productId"));
  const color = String(formData.get("color") ?? "");
  const regionCode = String(formData.get("regionCode") ?? "") || null;
  const action = String(formData.get("action")) as OverrideAction;
  if (!ACTIONS.includes(action)) throw new Error("Unknown action");
  const product = await queryOne<{ title: string }>(`select title from products where id = $1 and brand_id = $2`, [productId, session.brandId]);
  if (!product) throw new Error("Style not found");
  if (regionCode) {
    const region = await queryOne(`select 1 from regions where brand_id = $1 and code = $2`, [session.brandId, regionCode]);
    if (!region) throw new Error("Region not found");
  }
  await query(
    `insert into merch_overrides (brand_id, product_id, color, region_code, action, created_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (brand_id, product_id, color, (coalesce(region_code, '*'))) do update set
       action = excluded.action, created_by = excluded.created_by, created_at = now(), ends_at = null`,
    [session.brandId, productId, color, regionCode, action, session.userId],
  );
  await audit({
    brandId: session.brandId,
    actor: session.userId,
    action: `merch.${action}`,
    subject: `product:${productId}`,
    details: { title: product.title, color, region: regionCode ?? "everywhere" },
  });
  revalidatePath("/merchandising");
}

export async function clearOverride(formData: FormData) {
  const session = await requireSession();
  const id = String(formData.get("overrideId"));
  const removed = await queryOne<{ product_id: string; action: string; region_code: string | null }>(
    `delete from merch_overrides where id = $1 and brand_id = $2 returning product_id, action, region_code`,
    [id, session.brandId],
  );
  if (removed) {
    await audit({
      brandId: session.brandId,
      actor: session.userId,
      action: "merch.override.cleared",
      subject: `product:${removed.product_id}`,
      details: { was: removed.action, region: removed.region_code ?? "everywhere" },
    });
  }
  revalidatePath("/merchandising");
}

function bounded(formData: FormData, key: string, min: number, max: number, fallback: number) {
  const n = Number(formData.get(key));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export async function saveRules(formData: FormData) {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only owners and admins can change the rules");
  const current = await loadMerchPolicy(session.brandId);
  const policy: MerchPolicy = {
    ...current,
    justSoldHours: bounded(formData, "justSoldHours", 1, 168, current.justSoldHours),
    justSoldSlots: Math.round(bounded(formData, "justSoldSlots", 0, 12, current.justSoldSlots)),
    halfLifeHours: bounded(formData, "halfLifeHours", 6, 336, current.halfLifeHours),
    pushShare: bounded(formData, "pushSharePct", 0, 100, current.pushShare * 100) / 100,
    clearEvery: Math.round(bounded(formData, "clearEvery", 0, 50, current.clearEvery)),
    clearCoverWeeks: bounded(formData, "clearCoverWeeks", 1, 104, current.clearCoverWeeks),
    minSizeShare: bounded(formData, "minSizeSharePct", 0, 100, current.minSizeShare * 100) / 100,
    minUnits: Math.round(bounded(formData, "minUnits", 0, 1000, current.minUnits)),
    promiseCoverWeeks: bounded(formData, "promiseCoverWeeks", 0, 26, current.promiseCoverWeeks),
    showBadges: formData.get("showBadges") === "on",
    minViews: Math.round(bounded(formData, "minViews", 5, 10_000, current.minViews)),
    engagementWeight: bounded(formData, "engagementWeightPct", 0, 100, current.engagementWeight * 100) / 100,
    // The form lists every rule with a switch; one that isn't ticked is off.
    rules: Object.fromEntries(RULE_IDS.map((id) => [id, formData.get(`rule_${id}`) === "on"])) as Record<RuleId, boolean>,
  };
  await saveMerchPolicy(session.brandId, policy);
  await audit({ brandId: session.brandId, actor: session.userId, action: "merch.rules.updated", details: { policy } });
  revalidatePath("/merchandising");
}
