"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { saveAssumptions } from "@/lib/scenarios/load";
import { DRIVERS, type DriverId } from "@/lib/scenarios/model";

const ids = DRIVERS.map((d) => d.id) as [DriverId, ...DriverId[]];
const Change = z.object({ driver: z.enum(ids), worst: z.number().finite(), base: z.number().finite(), best: z.number().finite() });
const Input = z.object({ changes: z.array(Change).max(ids.length), resets: z.array(z.enum(ids)).max(ids.length) });

export type SaveResult = { ok: true } | { ok: false; error: string };

/** Saves best, base and worst values for every tab; a reset driver goes back to following its tab. */
export async function saveScenarioAssumptions(changes: unknown, resets: unknown): Promise<SaveResult> {
  const session = await requireSession();
  if (session.role === "member") return { ok: false, error: "Only owners and admins can save assumptions" };
  const parsed = Input.safeParse({ changes, resets });
  if (!parsed.success) return { ok: false, error: "Those values could not be read" };
  const { changes: c, resets: r } = parsed.data;
  await saveAssumptions(session.brandId, session.userId, c, r);
  await audit({ brandId: session.brandId, actor: session.userId, action: "scenarios.assumptions.updated", details: { changes: c, resets: r } });
  revalidatePath("/", "layout");
  return { ok: true };
}
