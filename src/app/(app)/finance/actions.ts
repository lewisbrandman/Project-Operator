"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { loadFinancePolicy, saveFinancePolicy } from "@/lib/finance/queries";
import { DEFAULT_CAPITAL, loadCapitalSettings, saveCapitalSettings, type CapitalSettings } from "@/lib/finance/capital";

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

export async function saveCapitalRules(formData: FormData) {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only owners and admins can change the rates");
  const current = await loadCapitalSettings(session.brandId);
  const next = { ...current };
  for (const key of Object.keys(DEFAULT_CAPITAL) as (keyof CapitalSettings)[]) {
    const raw = formData.get(key);
    if (raw === null || raw === "") continue;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) next[key] = Math.min(v, key === "ablLimit" || key === "marketingMonthly" || key === "cashOnHand" ? 1e12 : 1000);
  }
  await saveCapitalSettings(session.brandId, next);
  await audit({ brandId: session.brandId, actor: session.userId, action: "finance.capital.updated", details: { capital: next } });
  revalidatePath("/finance");
}
