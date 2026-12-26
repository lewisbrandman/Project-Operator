"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { loadFollowUpSettings, saveFollowUpSettings, type FollowUpSettings } from "@/lib/marketing/follow-up";

export async function saveFollowUp(formData: FormData) {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only owners and admins can change the follow-up email");
  const current = await loadFollowUpSettings(session.brandId);
  const text = (k: string, max: number) => String(formData.get(k) ?? "").trim().slice(0, max);
  const email = text("senderEmail", 200);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That email address doesn't look right");
  const life = Number(formData.get("lifeYears"));
  const next: FollowUpSettings = {
    senderName: text("senderName", 80),
    senderTitle: text("senderTitle", 80),
    senderEmail: email,
    subject: text("subject", 120),
    picks: formData.get("picks") === "3" ? 3 : 2,
    lifeYears: Number.isFinite(life) ? Math.min(30, Math.max(1, Math.round(life))) : current.lifeYears,
    joke: formData.get("joke") === "on",
    aboutMe: text("aboutMe", 140),
  };
  await saveFollowUpSettings(session.brandId, session.userId, next);
  await audit({ brandId: session.brandId, actor: session.userId, action: "marketing.follow_up.updated", details: { ...next } });
  revalidatePath("/marketing/follow-up");
}
