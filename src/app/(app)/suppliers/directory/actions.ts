"use server";

import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { directorySupplier } from "@/lib/directory";
import { upsertSupplier } from "@/lib/suppliers/queries";

/** Copies a directory supplier's public details into the brand's own suppliers, linked back to the entry. */
export async function addFromDirectory(formData: FormData) {
  const session = await requireSession();
  if (session.role === "member") throw new Error("Only admins can add suppliers");
  const s = await directorySupplier(String(formData.get("slug") ?? ""));
  if (!s) throw new Error("That supplier isn't in the directory");
  const existing = await queryOne<{ id: string }>(`select id from suppliers where brand_id = $1 and directory_id = $2 limit 1`, [session.brandId, s.id]);
  if (existing) redirect(`/suppliers/${existing.id}`);
  const email = s.contact && !/^https?:/.test(s.contact) ? s.contact : null;
  const id = await upsertSupplier(session.brandId, session.userId, null, {
    name: s.name,
    kind: ["factory", "agent", "mill", "trims"].includes(s.kind) ? s.kind : "other",
    status: "onboarding",
    country: s.country,
    city: s.city,
    contact_email: email,
    website: s.website,
    directory_id: s.id,
  });
  redirect(`/suppliers/${id}`);
}
