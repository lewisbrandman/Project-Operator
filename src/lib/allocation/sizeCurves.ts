import type { Grade } from "./types";

export type SizeSalesRow = { category: string; grade: Grade | "*"; size: string; units: number };

/**
 * Size curves: the share of a category's units each size sells, per store
 * grade, with a category-wide curve as fallback. A small prior is spread
 * evenly across sizes so thin data doesn't swing the curve.
 */
export class SizeCurves {
  private curves = new Map<string, Map<string, number>>();

  constructor(rows: SizeSalesRow[], priorUnits: number) {
    const totals = new Map<string, Map<string, number>>();
    const add = (curveKey: string, size: string, units: number) => {
      let sizes = totals.get(curveKey);
      if (!sizes) totals.set(curveKey, (sizes = new Map()));
      sizes.set(size, (sizes.get(size) ?? 0) + units);
    };
    for (const row of rows) {
      const units = Math.max(0, row.units);
      if (row.grade !== "*") add(`${row.category}|${row.grade}`, row.size, units);
      add(`${row.category}|*`, row.size, units);
    }
    for (const [curveKey, sizes] of totals) {
      const prior = sizes.size > 0 ? priorUnits / sizes.size : 0;
      const total = [...sizes.values()].reduce((a, b) => a + b + prior, 0);
      const shares = new Map<string, number>();
      for (const [size, units] of sizes) shares.set(size, total > 0 ? (units + prior) / total : 0);
      this.curves.set(curveKey, shares);
    }
  }

  /**
   * Shares for the given sizes of one option, summing to 1. Falls back from
   * the grade's curve to the category's, then to an even split. A size the
   * curve has never seen gets the smallest share the curve holds.
   */
  sharesFor(category: string, grade: Grade, sizes: string[]): Map<string, number> {
    const curve = this.curves.get(`${category}|${grade}`) ?? this.curves.get(`${category}|*`);
    const result = new Map<string, number>();
    if (!curve || sizes.length === 0) {
      for (const size of sizes) result.set(size, 1 / Math.max(sizes.length, 1));
      return result;
    }
    const known = [...curve.values()];
    const floor = known.length ? Math.min(...known) : 1;
    const raw = sizes.map((size) => curve.get(size) ?? floor);
    const sum = raw.reduce((a, b) => a + b, 0);
    sizes.forEach((size, i) => result.set(size, sum > 0 ? raw[i]! / sum : 1 / sizes.length));
    return result;
  }
}
