import type { SizeCurves } from "./sizeCurves";
import { key, type AllocationPolicy, type RateEstimate, type StoreRef, type VariantRef, type WeeklySales, type WeeklyStock } from "./types";

/**
 * Estimates each store's weekly rate of sale per size.
 *
 * Weeks when a size was out of stock don't count against it: a sold-out size
 * should not read as low demand. A size's own history is blended with its
 * option's history spread by the size curve, trusting the size's own numbers
 * more the more weeks it was in stock.
 *
 * `stock` holds end-of-week on-hand snapshots. When `haveSnapshots` is false
 * (a brand with no history yet), every week counts as in stock.
 */
export function estimateRates(input: {
  stores: StoreRef[];
  variants: VariantRef[];
  sales: WeeklySales[];
  stock: WeeklyStock[];
  haveSnapshots: boolean;
  curves: SizeCurves;
  policy: Pick<AllocationPolicy, "demand">;
  /** Limit the work to these `${storeId}|${optionKey}` pairs. Omit to estimate every pair. */
  ranged?: Set<string>;
}): Map<string, RateEstimate> {
  const { stores, variants, sales, stock, haveSnapshots, curves, policy, ranged } = input;
  const weeks = policy.demand.lookbackWeeks;
  const shrink = policy.demand.shrinkWeeks;

  const unitsByWeek = new Map<string, number[]>();
  for (const row of sales) {
    if (row.weekIndex < 0 || row.weekIndex >= weeks) continue;
    const k = key(row.locationId, row.variantId);
    let arr = unitsByWeek.get(k);
    if (!arr) unitsByWeek.set(k, (arr = new Array(weeks).fill(0)));
    arr[row.weekIndex]! += row.units;
  }

  const stockByWeek = new Map<string, number[]>();
  for (const row of stock) {
    if (row.weekIndex < 0 || row.weekIndex >= weeks) continue;
    const k = key(row.locationId, row.variantId);
    let arr = stockByWeek.get(k);
    if (!arr) stockByWeek.set(k, (arr = new Array(weeks).fill(0)));
    arr[row.weekIndex] = row.onHand;
  }

  /** In stock during week w if it sold that week or held stock at the end of it or of the week before. */
  const inStockWeeks = (k: string): boolean[] => {
    const units = unitsByWeek.get(k);
    if (!haveSnapshots) return new Array(weeks).fill(true);
    const onHand = stockByWeek.get(k);
    return Array.from({ length: weeks }, (_, w) => {
      if ((units?.[w] ?? 0) > 0) return true;
      const endOfWeek = onHand?.[w] ?? 0;
      const endOfPrior = onHand?.[w + 1] ?? 0;
      return endOfWeek > 0 || endOfPrior > 0;
    });
  };

  const byOption = new Map<string, VariantRef[]>();
  for (const v of variants) {
    let list = byOption.get(v.optionKey);
    if (!list) byOption.set(v.optionKey, (list = []));
    list.push(v);
  }

  const estimates = new Map<string, RateEstimate>();
  for (const store of stores) {
    for (const [optionKey, optionVariants] of byOption) {
      if (ranged && !ranged.has(`${store.id}|${optionKey}`)) continue;
      const category = optionVariants[0]!.category;
      const shares = curves.sharesFor(category, store.grade, optionVariants.map((v) => v.size));

      // Option level: units across all sizes over the weeks any size was in stock.
      let optionUnits = 0;
      const optionInStock = new Array(weeks).fill(false);
      const perSize = optionVariants.map((v) => {
        const k = key(store.id, v.id);
        const units = unitsByWeek.get(k) ?? [];
        const inStock = inStockWeeks(k);
        const unitsSold = units.reduce((a, b) => a + b, 0);
        optionUnits += unitsSold;
        inStock.forEach((s, w) => (optionInStock[w] ||= s));
        return { v, k, unitsSold, weeksInStock: inStock.filter(Boolean).length };
      });
      const optionWeeks = optionInStock.filter(Boolean).length;
      const optionRate = optionWeeks > 0 ? optionUnits / optionWeeks : 0;

      for (const { v, k, unitsSold, weeksInStock } of perSize) {
        const share = shares.get(v.size) ?? 0;
        const ownRate = weeksInStock > 0 ? unitsSold / weeksInStock : 0;
        const trust = weeksInStock / (weeksInStock + shrink);
        const rate = trust * ownRate + (1 - trust) * optionRate * share;
        estimates.set(k, { rate, unitsSold, weeksInStock, sizeShare: share });
      }
    }
  }
  return estimates;
}
