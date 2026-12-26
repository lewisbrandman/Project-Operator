"use server";

import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireSession, switchBrand } from "@/lib/auth";

export async function openBrand(formData: FormData) {
  const session = await requireSession();
  const brandId = String(formData.get("brandId") ?? "");
  if (brandId && brandId !== session.brandId && (await switchBrand(session.userId, brandId))) {
    await audit({ brandId, actor: session.userId, action: "session.brand.opened", subject: brandId });
  }
  redirect("/hub");
}
