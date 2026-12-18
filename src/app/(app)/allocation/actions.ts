"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { approveRun, createFirstAllocationRun, createReplenishmentRun, discardRun, updateLine } from "@/lib/allocation/runs";

export async function startReplenishment() {
  const session = await requireSession();
  const runId = await createReplenishmentRun(session.brandId, session.userId);
  redirect(`/allocation/${runId}`);
}

export async function startFirstAllocation() {
  const session = await requireSession();
  const runId = await createFirstAllocationRun(session.brandId, session.userId);
  redirect(`/allocation/${runId}`);
}

export async function saveLine(formData: FormData) {
  const session = await requireSession();
  const lineId = String(formData.get("lineId"));
  const runId = String(formData.get("runId"));
  const approvedQty = Number(formData.get("approvedQty"));
  const editReason = String(formData.get("editReason") ?? "").trim() || null;
  if (!Number.isFinite(approvedQty) || approvedQty < 0) throw new Error("Quantity must be zero or more");
  await updateLine(session.brandId, session.userId, lineId, { approvedQty, editReason });
  revalidatePath(`/allocation/${runId}`);
}

export async function approve(formData: FormData) {
  const session = await requireSession();
  const runId = String(formData.get("runId"));
  await approveRun(session.brandId, session.userId, runId);
  revalidatePath(`/allocation/${runId}`);
  revalidatePath("/allocation");
}

export async function discard(formData: FormData) {
  const session = await requireSession();
  const runId = String(formData.get("runId"));
  await discardRun(session.brandId, session.userId, runId);
  redirect("/allocation");
}
