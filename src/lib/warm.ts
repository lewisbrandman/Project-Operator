import { query } from "./db";
import { customerBaseNow } from "./marketing/audit";
import { recompute } from "./page-cache";
import { warmValueAdded } from "./hub/value";
import { warmScenario } from "./scenarios/load";

/** Works out each brand's slow summaries ahead of the first visit (nightly, and after a deploy). */
export async function warmPageCaches(brandIds?: string[]) {
  const ids = brandIds ?? (await query<{ id: string }>(`select id from brands`)).map((b) => b.id);
  const version = new Date().toISOString().slice(0, 10);
  for (const id of ids) {
    await recompute(id, "customer-base", () => customerBaseNow(id), { version });
    await warmValueAdded(id);
    await warmScenario(id);
  }
}
