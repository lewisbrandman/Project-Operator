"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { loadFinancePolicy, saveFinancePolicy } from "@/lib/finance/queries";

export async function saveFinanceRules(formData: FormData) {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only owners and admins can change the rules");
  const current = await loadFinancePolicy(session.brandId);
  const n = (k: string, min: number, max: number, fallback: number) => {
    const v = Number(formData.get(k));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  };
  const policy = {
    targetCoverWeeks: n("targetCoverWeeks", 1, 52, current.targetCoverWeeks),
    horizonWeeks: n("horizonWeeks", 1, 52, current.horizonWeeks),
  };
  await saveFinancePolicy(session.brandId, policy);
  await audit({ brandId: session.brandId, actor: session.userId, action: "finance.rules.updated", details: { policy } });
  revalidatePath("/finance");
}
