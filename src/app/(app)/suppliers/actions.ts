"use server";

import { safeUrl } from "@/lib/directory";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { advancePurchaseOrder, createPurchaseOrder, moveExpectedDate, upsertSupplier } from "@/lib/suppliers/queries";

const text = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? "").trim();
  return v === "" ? null : v;
};
const int = (f: FormData, k: string) => {
  const v = text(f, k);
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A supplier's website as a full https link, or null; "acme.com" becomes "https://acme.com/". */
function website(v: string | null) {
  if (!v) return null;
  const url = safeUrl(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  if (!url) throw new Error("That website doesn't look right");
  return url;
}

function supplierFields(f: FormData) {
  const email = text(f, "contact_email");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That email address doesn't look right");
  const kind = text(f, "kind");
  const status = text(f, "status");
  return {
    name: text(f, "name"),
    kind: kind && ["factory", "agent", "mill", "trims", "other"].includes(kind) ? kind : null,
    status: status && ["active", "onboarding", "paused"].includes(status) ? status : null,
    country: text(f, "country")?.toUpperCase().slice(0, 2) ?? null,
    city: text(f, "city"),
    contact_name: text(f, "contact_name"),
    contact_email: email,
    lead_time_days: int(f, "lead_time_days"),
    deposit_pct: int(f, "deposit_pct"),
    balance_days: int(f, "balance_days"),
    currency: text(f, "currency")?.toUpperCase().slice(0, 3) ?? null,
    incoterm: text(f, "incoterm")?.toUpperCase() ?? null,
    moq_units: int(f, "moq_units"),
    notes: text(f, "notes"),
    website: website(text(f, "website")),
  };
}

export async function createSupplier(formData: FormData) {
  const session = await requireSession();
  const fields = supplierFields(formData);
  if (!fields.name) throw new Error("A supplier needs a name");
  const id = await upsertSupplier(session.brandId, session.userId, null, fields);
  redirect(`/suppliers/${id}`);
}

export async function updateSupplier(formData: FormData) {
  const session = await requireSession();
  const id = String(formData.get("supplierId"));
  await upsertSupplier(session.brandId, session.userId, id, supplierFields(formData));
  revalidatePath(`/suppliers/${id}`);
  revalidatePath("/suppliers");
}

export async function newPurchaseOrder(formData: FormData) {
  const session = await requireSession();
  const supplierId = String(formData.get("supplierId"));
  const [productId, color = ""] = String(formData.get("option") ?? "").split("|");
  const units = int(formData, "units");
  const expectedAt = text(formData, "expectedAt");
  const unitCost = text(formData, "unitCost");
  if (!productId || !units || units <= 0) throw new Error("Choose a style and a number of units");
  if (!expectedAt || !DATE.test(expectedAt)) throw new Error("Choose the date it is due in the warehouse");
  await createPurchaseOrder(session.brandId, session.userId, {
    supplierId,
    productId,
    color,
    units,
    unitCost: unitCost === null ? null : Number(unitCost),
    expectedAt,
    status: formData.get("draft") ? "draft" : "placed",
  });
  revalidatePath(`/suppliers/${supplierId}`);
  revalidatePath("/suppliers");
  revalidatePath("/finance");
}

export async function advanceOrder(formData: FormData) {
  const session = await requireSession();
  await advancePurchaseOrder(session.brandId, session.userId, String(formData.get("poId")));
  revalidatePath(`/suppliers/${String(formData.get("supplierId"))}`);
  revalidatePath("/suppliers");
  revalidatePath("/finance");
}

export async function moveOrderDate(formData: FormData) {
  const session = await requireSession();
  const expectedAt = text(formData, "expectedAt");
  if (!expectedAt || !DATE.test(expectedAt)) throw new Error("Choose a date");
  await moveExpectedDate(session.brandId, session.userId, String(formData.get("poId")), expectedAt, text(formData, "reason"));
  revalidatePath(`/suppliers/${String(formData.get("supplierId"))}`);
  revalidatePath("/suppliers");
  revalidatePath("/finance");
}
