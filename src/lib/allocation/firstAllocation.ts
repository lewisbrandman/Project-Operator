import { MinHeap, splitByShares } from "./rounding";
import type { SizeCurves } from "./sizeCurves";
import type { AllocationPolicy, Grade, PlannedLine, PlanSummary, StoreRef, VariantRef, WarehouseSupply } from "./types";

const GRADE_ORDER: Record<Grade, number> = { A: 0, B: 1, C: 2 };

/**
 * First allocation of a new drop: options with warehouse stock that no store
 * has carried yet. Each eligible store gets its grade's units per option,
 * split across sizes by its size curve. A share of the buy stays in the
 * warehouse for replenishment and the web. When the drop can't fill every
 * target, each size's units go to the store furthest below its target,
 * best grades first.
 */
export function planFirstAllocation(input: {
  stores: StoreRef[];
  /** Only the variants of the new options to allocate. */
  variants: VariantRef[];
  supply: WarehouseSupply[];
  curves: SizeCurves;
  policy: AllocationPolicy;
}): { lines: PlannedLine[]; summary: PlanSummary } {
  const { stores, variants, supply, curves, policy } = input;
  const eligible = stores.filter((s) => policy.firstAllocation.grades.includes(s.grade));

  const byOption = new Map<string, VariantRef[]>();
  for (const v of variants) {
    let list = byOption.get(v.optionKey);
    if (!list) byOption.set(v.optionKey, (list = []));
    list.push(v);
  }

  const sourcesByVariant = new Map<string, { locationId: string; remaining: number }[]>();
  for (const s of supply) {
    if (s.available <= 0) continue;
    let list = sourcesByVariant.get(s.variantId);
    if (!list) sourcesByVariant.set(s.variantId, (list = []));
    list.push({ locationId: s.locationId, remaining: s.available });
  }
  for (const list of sourcesByVariant.values()) list.sort((a, b) => b.remaining - a.remaining);

  const lines: PlannedLine[] = [];
  let unitsShort = 0;
  let rationedVariants = 0;

  for (const optionVariants of byOption.values()) {
    const sizes = optionVariants.map((v) => v.size);
    const category = optionVariants[0]!.category;

    // Target per store per size.
    const targets = new Map<string, Map<string, number>>(); // storeId -> variantId -> units
    for (const store of eligible) {
      const shares = curves.sharesFor(category, store.grade, sizes);
      const split = splitByShares(
        policy.firstAllocation.unitsPerOption[store.grade],
        optionVariants.map((v) => shares.get(v.size) ?? 0),
      );
      targets.set(store.id, new Map(optionVariants.map((v, i) => [v.id, split[i]!])));
    }

    for (const variant of optionVariants) {
      const sources = sourcesByVariant.get(variant.id) ?? [];
      const available = sources.reduce((a, s) => a + s.remaining, 0);
      let pool = Math.floor(available * (1 - policy.firstAllocation.holdbackShare));
      const wants = eligible
        .map((store) => ({ store, target: targets.get(store.id)?.get(variant.id) ?? 0, allocated: 0 }))
        .filter((w) => w.target > 0);
      const totalWanted = wants.reduce((a, w) => a + w.target, 0);
      const rationed = pool < totalWanted;
      if (rationed) {
        rationedVariants += 1;
        unitsShort += totalWanted - pool;
        const heap = new MinHeap<(typeof wants)[number]>();
        const priority = (w: (typeof wants)[number]) => (w.allocated / w.target) * 1000 + GRADE_ORDER[w.store.grade];
        for (const w of wants) heap.push(w, priority(w));
        while (pool > 0 && heap.size > 0) {
          const w = heap.pop()!;
          w.allocated += 1;
          pool -= 1;
          if (w.allocated < w.target) heap.push(w, priority(w));
        }
      } else {
        for (const w of wants) w.allocated = w.target;
      }

      for (const w of wants) {
        let left = w.allocated;
        for (const source of sources) {
          if (left <= 0) break;
          const take = Math.min(left, source.remaining);
          if (take <= 0) continue;
          source.remaining -= take;
          left -= take;
          const short = w.allocated < w.target;
          const flags = short ? ["rationed"] : [];
          if (take >= policy.review.largeMoveUnits) flags.push("large");
          lines.push({
            variantId: variant.id,
            fromLocationId: source.locationId,
            toLocationId: w.store.id,
            qty: take,
            reason: short
              ? `New drop for a grade ${w.store.grade} store: ${w.allocated} of ${w.target} planned, the drop is short.`
              : `New drop for a grade ${w.store.grade} store: ${w.target} by its size curve.`,
            flags,
            metrics: { rate: 0, onHand: 0, inTransit: 0, min: 0, max: w.target, need: w.target, coverAfterWeeks: null },
          });
        }
      }
    }
  }

  return {
    lines,
    summary: {
      lines: lines.length,
      units: lines.reduce((a, l) => a + l.qty, 0),
      stores: new Set(lines.map((l) => l.toLocationId)).size,
      variants: new Set(lines.map((l) => l.variantId)).size,
      unitsShort,
      rationedVariants,
    },
  };
}
