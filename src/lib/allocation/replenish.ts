import { estimateRates } from "./demand";
import { MinHeap } from "./rounding";
import type { SizeCurves } from "./sizeCurves";
import {
  key,
  type AllocationPolicy,
  type Grade,
  type PlannedLine,
  type PlanSummary,
  type RateEstimate,
  type StorePosition,
  type StoreRef,
  type VariantRef,
  type WarehouseSupply,
  type WeeklySales,
  type WeeklyStock,
} from "./types";

const GRADE_ORDER: Record<Grade, number> = { A: 0, B: 1, C: 2 };
const EPSILON_RATE = 0.05;

export type ReplenishmentInput = {
  stores: StoreRef[];
  variants: VariantRef[];
  sales: WeeklySales[];
  stock: WeeklyStock[];
  haveSnapshots: boolean;
  positions: StorePosition[];
  supply: WarehouseSupply[];
  /** Units per variant the warehouse must keep back (wholesale commitments plus the web reserve). */
  reserved: Map<string, number>;
  curves: SizeCurves;
  policy: AllocationPolicy;
};

type Need = {
  store: StoreRef;
  variant: VariantRef;
  estimate: RateEstimate;
  onHand: number;
  inTransit: number;
  min: number;
  max: number;
  need: number;
  allocated: number;
};

/**
 * Weekly warehouse-to-store replenishment.
 *
 * For every size of every option a store carries, set a min and a max from
 * the store's rate of sale and its grade's weeks of cover (plus a display
 * minimum for core sizes). When stock plus in-transit falls below the min,
 * top it up to the max. When the warehouse can't cover every store, ration:
 * first bring stores to their min, then to their max, each unit going to the
 * store with the fewest weeks of cover, best grades first on a tie.
 */
export function planReplenishment(input: ReplenishmentInput): { lines: PlannedLine[]; summary: PlanSummary } {
  const { stores, variants, positions, supply, reserved, policy } = input;
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const storeById = new Map(stores.map((s) => [s.id, s]));

  const positionByKey = new Map<string, StorePosition>();
  for (const p of positions) {
    if (storeById.has(p.locationId)) positionByKey.set(key(p.locationId, p.variantId), p);
  }

  // A store carries an option when it holds or is owed stock in any size, or sold it in the window.
  const ranged = new Set<string>();
  for (const p of positionByKey.values()) {
    const v = variantById.get(p.variantId);
    if (v && p.onHand + p.inTransit > 0) ranged.add(`${p.locationId}|${v.optionKey}`);
  }
  for (const s of input.sales) {
    const v = variantById.get(s.variantId);
    if (v && storeById.has(s.locationId) && s.units > 0 && s.weekIndex < policy.demand.lookbackWeeks) {
      ranged.add(`${s.locationId}|${v.optionKey}`);
    }
  }

  const estimates = estimateRates({
    stores,
    variants,
    sales: input.sales,
    stock: input.stock,
    haveSnapshots: input.haveSnapshots,
    curves: input.curves,
    policy,
    ranged,
  });

  // Needs per variant.
  const needsByVariant = new Map<string, Need[]>();
  for (const [k, estimate] of estimates) {
    const [storeId, variantId] = k.split("|") as [string, string];
    const store = storeById.get(storeId)!;
    const variant = variantById.get(variantId)!;
    const rule = policy.cover[store.grade];
    const position = positionByKey.get(k);
    const onHand = Math.max(0, position?.onHand ?? 0);
    const inTransit = Math.max(0, position?.inTransit ?? 0);
    const isCore = estimate.sizeShare >= policy.sizeCurve.coreSizeMinShare;
    const display = isCore ? rule.minDisplay : 0;
    const min = Math.max(display, Math.ceil(estimate.rate * rule.minWeeks));
    const max = Math.max(min, Math.ceil(estimate.rate * rule.maxWeeks));
    const have = onHand + inTransit;
    if (have >= min || max === 0) continue;
    const need: Need = { store, variant, estimate, onHand, inTransit, min, max, need: max - have, allocated: 0 };
    let list = needsByVariant.get(variantId);
    if (!list) needsByVariant.set(variantId, (list = []));
    list.push(need);
  }

  // Warehouse supply per variant, largest source first.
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

  for (const [variantId, needs] of needsByVariant) {
    const sources = sourcesByVariant.get(variantId) ?? [];
    const totalAvailable = sources.reduce((a, s) => a + s.remaining, 0);
    let pool = Math.max(0, totalAvailable - (reserved.get(variantId) ?? 0));
    const totalNeed = needs.reduce((a, n) => a + n.need, 0);
    const rationed = pool < totalNeed;

    if (!rationed) {
      for (const n of needs) n.allocated = n.need;
    } else {
      rationedVariants += 1;
      unitsShort += totalNeed - pool;
      // Pass 1 brings stores to their min, pass 2 to their max.
      for (const ceiling of ["min", "max"] as const) {
        const heap = new MinHeap<Need>();
        const priority = (n: Need) => {
          const cover = (n.onHand + n.inTransit + n.allocated) / Math.max(n.estimate.rate, EPSILON_RATE);
          // Cover in weeks dominates; grade then rate break ties.
          return cover * 1000 + GRADE_ORDER[n.store.grade] * 10 - Math.min(n.estimate.rate, 9.9);
        };
        const target = (n: Need) => n[ceiling] - n.onHand - n.inTransit;
        for (const n of needs) if (n.allocated < target(n)) heap.push(n, priority(n));
        while (pool > 0 && heap.size > 0) {
          const n = heap.pop()!;
          n.allocated += 1;
          pool -= 1;
          if (n.allocated < target(n)) heap.push(n, priority(n));
        }
      }
    }

    // Draw each store's units from the warehouses, largest first.
    for (const n of needs) {
      let left = n.allocated;
      for (const source of sources) {
        if (left <= 0) break;
        const take = Math.min(left, source.remaining);
        if (take <= 0) continue;
        source.remaining -= take;
        left -= take;
        lines.push(buildLine(n, source.locationId, take, rationed && n.allocated < n.need, policy));
      }
    }
  }

  // Exceptions first, then by store and option.
  lines.sort(
    (a, b) =>
      Number(b.flags.length > 0) - Number(a.flags.length > 0) ||
      a.toLocationId.localeCompare(b.toLocationId) ||
      (variantById.get(a.variantId)?.optionLabel ?? "").localeCompare(variantById.get(b.variantId)?.optionLabel ?? ""),
  );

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

function buildLine(n: Need, fromLocationId: string, qty: number, rationed: boolean, policy: AllocationPolicy): PlannedLine {
  const flags: string[] = [];
  if (rationed) flags.push("rationed");
  if (qty >= policy.review.largeMoveUnits) flags.push("large");
  const have = n.onHand + n.inTransit;
  const after = have + n.allocated;
  const coverAfterWeeks = n.estimate.rate > 0 ? round1(after / n.estimate.rate) : null;
  const rateText = n.estimate.rate > 0 ? `Sells ${round1(n.estimate.rate)}/wk` : "No recent sales";
  const stockText = n.inTransit > 0 ? `${n.onHand} on hand + ${n.inTransit} in transit` : `${n.onHand} on hand`;
  const sendText = rationed
    ? `Sending ${n.allocated} of ${n.need} wanted: warehouse is short`
    : `Sending ${n.allocated} to reach ${after}`;
  const coverText = coverAfterWeeks !== null ? ` (${coverAfterWeeks} wks cover)` : "";
  return {
    variantId: n.variant.id,
    fromLocationId,
    toLocationId: n.store.id,
    qty,
    reason: `${rateText}. ${stockText}, below min ${n.min}. ${sendText}${coverText}.`,
    flags,
    metrics: {
      rate: round2(n.estimate.rate),
      onHand: n.onHand,
      inTransit: n.inTransit,
      min: n.min,
      max: n.max,
      need: n.need,
      coverAfterWeeks,
    },
  };
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
