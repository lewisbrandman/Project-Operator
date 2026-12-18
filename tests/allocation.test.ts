import { describe, expect, it } from "vitest";
import { estimateRates } from "@/lib/allocation/demand";
import { planFirstAllocation } from "@/lib/allocation/firstAllocation";
import { gradeStores } from "@/lib/allocation/grading";
import { planReplenishment, type ReplenishmentInput } from "@/lib/allocation/replenish";
import { MinHeap, splitByShares } from "@/lib/allocation/rounding";
import { SizeCurves } from "@/lib/allocation/sizeCurves";
import { DEFAULT_POLICY, key, type StoreRef, type VariantRef, type WeeklySales } from "@/lib/allocation/types";

const SIZES = ["S", "M", "L", "XL"];
const tee = (size: string): VariantRef => ({
  id: `tee-${size}`,
  optionKey: "tee-navy",
  optionLabel: "Classic Tee / Navy",
  category: "Tees",
  size,
});
const variants = SIZES.map(tee);
const flatCurves = new SizeCurves(
  SIZES.map((size) => ({ category: "Tees", grade: "*" as const, size, units: 100 })),
  0,
);

function weeklySales(locationId: string, variantId: string, perWeek: number[]): WeeklySales[] {
  return perWeek.map((units, weekIndex) => ({ locationId, variantId, weekIndex, units }));
}

describe("splitByShares", () => {
  it("always sums to the total", () => {
    expect(splitByShares(10, [0.25, 0.25, 0.25, 0.25])).toEqual([3, 3, 2, 2]);
    expect(splitByShares(7, [1, 2, 4])).toEqual([1, 2, 4]);
    expect(splitByShares(5, [0, 0])).toEqual([3, 2]);
    expect(splitByShares(0, [1, 1])).toEqual([0, 0]);
  });
});

describe("MinHeap", () => {
  it("pops in priority order", () => {
    const heap = new MinHeap<string>();
    [5, 1, 4, 2, 3].forEach((p) => heap.push(`p${p}`, p));
    expect([heap.pop(), heap.pop(), heap.pop(), heap.pop(), heap.pop(), heap.pop()]).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      undefined,
    ]);
  });
});

describe("gradeStores", () => {
  const sales = Array.from({ length: 10 }, (_, i) => ({ locationId: `s${i}`, netSales: 1000 - i * 100 }));

  it("grades the top 20% A, the next 40% B and the rest C", () => {
    const grades = gradeStores(sales, DEFAULT_POLICY);
    expect(["s0", "s1"].map((id) => grades.get(id))).toEqual(["A", "A"]);
    expect(["s2", "s3", "s4", "s5"].map((id) => grades.get(id))).toEqual(["B", "B", "B", "B"]);
    expect(["s6", "s7", "s8", "s9"].map((id) => grades.get(id))).toEqual(["C", "C", "C", "C"]);
  });

  it("keeps a locked grade and always has at least one A", () => {
    const grades = gradeStores(sales, DEFAULT_POLICY, new Map([["s9", "A" as const]]));
    expect(grades.get("s9")).toBe("A");
    expect(gradeStores([{ locationId: "only", netSales: 5 }], DEFAULT_POLICY).get("only")).toBe("A");
  });
});

describe("SizeCurves", () => {
  const curves = new SizeCurves(
    [
      { category: "Tees", grade: "A", size: "M", units: 60 },
      { category: "Tees", grade: "A", size: "L", units: 40 },
      { category: "Tees", grade: "C", size: "S", units: 10 },
    ],
    0,
  );

  it("uses the grade's curve and renormalises to the option's sizes", () => {
    const shares = curves.sharesFor("Tees", "A", ["M", "L"]);
    expect(shares.get("M")).toBeCloseTo(0.6);
    expect(shares.get("L")).toBeCloseTo(0.4);
  });

  it("falls back to the category curve, then an even split", () => {
    const b = curves.sharesFor("Tees", "B", ["S", "M", "L"]);
    expect(b.get("M")).toBeCloseTo(60 / 110);
    const unknown = curves.sharesFor("Hoodies", "A", ["S", "M"]);
    expect(unknown.get("S")).toBeCloseTo(0.5);
  });
});

describe("estimateRates", () => {
  const store: StoreRef = { id: "st1", name: "Store 1", grade: "A" };

  it("does not count out-of-stock weeks as low demand", () => {
    // Sold 4 a week for the two weeks it had stock, then sold out for six weeks.
    const sales = weeklySales("st1", "tee-M", [0, 0, 0, 0, 0, 0, 4, 4]);
    const stock = [
      { locationId: "st1", variantId: "tee-M", weekIndex: 7, onHand: 4 },
      { locationId: "st1", variantId: "tee-M", weekIndex: 6, onHand: 0 },
    ];
    const rates = estimateRates({
      stores: [store],
      variants: [tee("M")],
      sales,
      stock,
      haveSnapshots: true,
      curves: flatCurves,
      policy: DEFAULT_POLICY,
    });
    const estimate = rates.get(key("st1", "tee-M"))!;
    expect(estimate.weeksInStock).toBe(2);
    // Naive rate would be 8 / 8 = 1 a week. Corrected rate is much closer to 4.
    expect(estimate.rate).toBeGreaterThan(2.5);
  });

  it("borrows from the option's history for a size with little stock history", () => {
    const sales = [
      ...weeklySales("st1", "tee-M", [3, 3, 3, 3, 3, 3, 3, 3]),
      ...weeklySales("st1", "tee-L", [3, 3, 3, 3, 3, 3, 3, 3]),
    ];
    const rates = estimateRates({
      stores: [store],
      variants: [tee("M"), tee("L"), tee("S")],
      sales,
      stock: [],
      haveSnapshots: true,
      curves: flatCurves,
      policy: DEFAULT_POLICY,
    });
    const small = rates.get(key("st1", "tee-S"))!;
    expect(small.weeksInStock).toBe(0);
    // Option sells 6 a week; S takes a third of this option's curve.
    expect(small.rate).toBeCloseTo(2, 5);
  });
});

describe("planReplenishment", () => {
  const stores: StoreRef[] = [
    { id: "a1", name: "Flagship", grade: "A" },
    { id: "c1", name: "Outlet", grade: "C" },
  ];
  const warehouse = "wh";

  const base = (overrides: Partial<ReplenishmentInput> = {}): ReplenishmentInput => ({
    stores,
    variants,
    sales: [
      ...SIZES.flatMap((s) => weeklySales("a1", `tee-${s}`, [2, 2, 2, 2, 2, 2, 2, 2])),
      ...SIZES.flatMap((s) => weeklySales("c1", `tee-${s}`, [1, 1, 1, 1, 1, 1, 1, 1])),
    ],
    stock: [],
    haveSnapshots: false,
    positions: SIZES.flatMap((s) => [
      { locationId: "a1", variantId: `tee-${s}`, onHand: 1, inTransit: 0 },
      { locationId: "c1", variantId: `tee-${s}`, onHand: 1, inTransit: 0 },
    ]),
    supply: SIZES.map((s) => ({ locationId: warehouse, variantId: `tee-${s}`, available: 100 })),
    reserved: new Map(),
    curves: flatCurves,
    policy: DEFAULT_POLICY,
    ...overrides,
  });

  it("tops a store below its min up to its max", () => {
    const { lines, summary } = planReplenishment(base());
    const flagshipM = lines.find((l) => l.toLocationId === "a1" && l.variantId === "tee-M")!;
    // A grade: 2/wk, min 3 wks = 6, max 6 wks = 12. Has 1, so sends 11.
    expect(flagshipM.metrics.min).toBe(6);
    expect(flagshipM.metrics.max).toBe(12);
    expect(flagshipM.qty).toBe(11);
    expect(flagshipM.fromLocationId).toBe(warehouse);
    expect(flagshipM.reason).toContain("Sells 2/wk");
    // C grade: 1/wk, min 2, max 4. Has 1, so sends 3.
    const outletM = lines.find((l) => l.toLocationId === "c1" && l.variantId === "tee-M")!;
    expect(outletM.qty).toBe(3);
    expect(summary.stores).toBe(2);
    expect(summary.unitsShort).toBe(0);
  });

  it("sends nothing to a store at or above its min", () => {
    const positions = SIZES.flatMap((s) => [
      { locationId: "a1", variantId: `tee-${s}`, onHand: 4, inTransit: 2 },
      { locationId: "c1", variantId: `tee-${s}`, onHand: 2, inTransit: 0 },
    ]);
    expect(planReplenishment(base({ positions })).lines).toHaveLength(0);
  });

  it("rations a short warehouse to the store with the least cover first", () => {
    const supply = [{ locationId: warehouse, variantId: "tee-M", available: 5 }];
    const { lines, summary } = planReplenishment(base({ supply }));
    const byStore = Object.fromEntries(lines.map((l) => [l.toLocationId, l.qty]));
    // Both start with 1 unit: the flagship has half a week of cover, the outlet a week,
    // so the flagship gets units first.
    expect((byStore.a1 ?? 0) + (byStore.c1 ?? 0)).toBe(5);
    expect(byStore.a1).toBeGreaterThan(byStore.c1 ?? 0);
    expect(lines.every((l) => l.flags.includes("rationed"))).toBe(true);
    // Every size is short: M has 5 units, the other sizes have none. Each size wants 11 + 3.
    expect(summary.rationedVariants).toBe(4);
    expect(summary.unitsShort).toBe(4 * 14 - 5);
  });

  it("keeps reserved units in the warehouse", () => {
    const supply = [{ locationId: warehouse, variantId: "tee-M", available: 10 }];
    const { lines } = planReplenishment(base({ supply, reserved: new Map([["tee-M", 8]]) }));
    expect(lines.reduce((a, l) => a + l.qty, 0)).toBe(2);
  });

  it("splits a line across warehouses when the largest can't cover it", () => {
    const supply = [
      { locationId: "wh1", variantId: "tee-M", available: 8 },
      { locationId: "wh2", variantId: "tee-M", available: 20 },
    ];
    const { lines } = planReplenishment(base({ supply, stores: [stores[0]!] }));
    const flagship = lines.filter((l) => l.variantId === "tee-M");
    expect(flagship.map((l) => [l.fromLocationId, l.qty])).toEqual([["wh2", 11]]);
  });

  it("keeps a display minimum of core sizes in a store that carries the option", () => {
    // The flagship sold only M; S, L and XL never sold but are core sizes on a flat curve.
    const sales = weeklySales("a1", "tee-M", [1, 0, 0, 0, 0, 0, 0, 0]);
    const positions = [{ locationId: "a1", variantId: "tee-M", onHand: 3, inTransit: 0 }];
    const { lines } = planReplenishment(base({ sales, positions, stores: [stores[0]!] }));
    const sizesSent = lines.map((l) => l.variantId).sort();
    expect(sizesSent).toEqual(["tee-L", "tee-S", "tee-XL"]);
    expect(lines.every((l) => l.qty >= DEFAULT_POLICY.cover.A.minDisplay)).toBe(true);
  });

  it("does not range an option into a store that has never carried it", () => {
    const sales = weeklySales("a1", "tee-M", [2, 2, 2, 2, 2, 2, 2, 2]);
    const positions = [{ locationId: "a1", variantId: "tee-M", onHand: 0, inTransit: 0 }];
    const { lines } = planReplenishment(base({ sales, positions }));
    expect(lines.some((l) => l.toLocationId === "c1")).toBe(false);
  });
});

describe("planFirstAllocation", () => {
  const stores: StoreRef[] = [
    { id: "a1", name: "Flagship", grade: "A" },
    { id: "b1", name: "Mall", grade: "B" },
  ];

  it("splits each store's units by its size curve and holds back a share", () => {
    const supply = SIZES.map((s) => ({ locationId: "wh", variantId: `tee-${s}`, available: 100 }));
    const { lines, summary } = planFirstAllocation({ stores, variants, supply, curves: flatCurves, policy: DEFAULT_POLICY });
    const flagship = lines.filter((l) => l.toLocationId === "a1").reduce((a, l) => a + l.qty, 0);
    const mall = lines.filter((l) => l.toLocationId === "b1").reduce((a, l) => a + l.qty, 0);
    expect(flagship).toBe(12);
    expect(mall).toBe(8);
    expect(summary.unitsShort).toBe(0);
  });

  it("favours the better grade when the drop is short", () => {
    // 5 units of M, 40% held back: 3 to allocate. A wants 3 of M, B wants 2.
    const supply = [{ locationId: "wh", variantId: "tee-M", available: 5 }];
    const { lines } = planFirstAllocation({ stores, variants, supply, curves: flatCurves, policy: DEFAULT_POLICY });
    const total = lines.reduce((a, l) => a + l.qty, 0);
    expect(total).toBe(3);
    const flagship = lines.find((l) => l.toLocationId === "a1")!;
    expect(flagship.qty).toBeGreaterThanOrEqual(2);
  });
});
