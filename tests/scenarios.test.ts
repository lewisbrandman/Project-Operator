import { describe, expect, it } from "vitest";
import {
  DRIVER,
  DRIVERS,
  forecast,
  fromInput,
  measuredAssumptions,
  mergeAssumptions,
  ordered,
  runCases,
  sensitivity,
  toInput,
  valuesFor,
  type DriverId,
  type ForecastInput,
  type Measured,
} from "../src/lib/scenarios/model";

const m = (value: number | null, worst: number, best: number): Measured => ({ value, worst, base: value ?? 0, best, basis: "" });

function input(): ForecastInput {
  const measured: Record<DriverId, Measured> = {
    growth_pos: m(0.1, 0, 0.2),
    growth_online: m(0.2, 0.1, 0.3),
    growth_wholesale: m(0, -0.1, 0.1),
    instock: m(0.8, 0.75, 0.85),
    conversion: m(0.01, 0.009, 0.011),
    discount: m(0.1, 0.12, 0.08),
    repeat: m(0.3, 0.28, 0.32),
    days_late: m(5, 14, 0),
  };
  return {
    today: "2026-12-16",
    horizonWeeks: 4,
    targetCoverWeeks: 4,
    history: [],
    future: ["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04"].map((weekStart) => ({ weekStart, start: [1000, 500, 100] })),
    method: { pos: "last_year", online: "last_year", wholesale: "last_year" },
    lastYearTotal: 6400,
    retailCostRatio: 0.36,
    wholesaleMargin: 0.5,
    returningShare: 0.5,
    categories: [{ category: "Tees", weeklyCogs: 500, stockCost: 3000 }],
    receipts: [{ category: "Tees", expectedAt: "2026-12-20", cost: 1000 }],
    measured,
  };
}

describe("best, base and worst case", () => {
  it("grows last year's weeks by each channel's rate, and margin follows the discount", () => {
    const i = input();
    const base = forecast(i, valuesFor(measuredAssumptions(i.measured), "base"));
    const w = base.weeks[0]!;
    expect(w.sales[0]).toBeCloseTo(1100); // stores: +10%, in-stock and repeat at what was measured
    expect(w.sales[1]).toBeCloseTo(600); // online: +20%
    expect(w.sales[2]).toBeCloseTo(100);
    // Retail margin 1 − 0.36 / 0.9 = 60%; wholesale 50%.
    expect(w.gm).toBeCloseTo(1700 * 0.6 + 100 * 0.5);
    expect(base.totals.sales).toBeCloseTo(1800 * 4);
    expect(base.totals.vsLastYear).toBeCloseTo(7200 / 6400 - 1);
  });

  it("moves store sales with in-stock, online with conversion and both with returning customers", () => {
    const i = input();
    const v = valuesFor(measuredAssumptions(i.measured), "base");
    const w = forecast(i, { ...v, instock: 0.88, conversion: 0.012, repeat: 0.36 }).weeks[0]!;
    // Repeat 0.36 against 0.30, half of sales from returning customers: ×1.1.
    expect(w.sales[0]).toBeCloseTo(1100 * 1.1 * 1.1);
    expect(w.sales[1]).toBeCloseTo(600 * 1.2 * 1.1);
    expect(w.sales[2]).toBeCloseTo(100);
  });

  it("lands stock on order later when deliveries run late, which changes stock and open to buy", () => {
    const i = input();
    const v = valuesFor(measuredAssumptions(i.measured), "base");
    const onTime = forecast(i, { ...v, days_late: 0 });
    const late = forecast(i, { ...v, days_late: 60 });
    // On time, the 1,000 lands in the first week; 60 days late, after these four weeks.
    expect(onTime.weeks[0]!.stockCost - late.weeks[0]!.stockCost).toBeCloseTo(1000);
    expect(late.totals.openToBuy - onTime.totals.openToBuy).toBeCloseTo(1000);
    expect(late.totals.gm).toBeCloseTo(onTime.totals.gm);
  });

  it("flags the week stock runs out", () => {
    const i = input();
    const v = valuesFor(measuredAssumptions(i.measured), "base");
    const r = forecast(i, { ...v, growth_pos: 2 });
    expect(r.totals.stockOutWeek).not.toBeNull();
    expect(r.totals.closingStock).toBe(0);
  });

  it("puts every driver at its worst, or best, at once", () => {
    const i = input();
    const cases = runCases(i, measuredAssumptions(i.measured));
    expect(cases.worst.totals.sales).toBeLessThan(cases.base.totals.sales);
    expect(cases.best.totals.sales).toBeGreaterThan(cases.base.totals.sales);
    expect(cases.worst.totals.gmPct!).toBeLessThan(cases.best.totals.gmPct!);
  });

  it("ranks what moves gross margin most, one driver at a time", () => {
    const i = input();
    const { swings, base } = sensitivity(i, measuredAssumptions(i.measured));
    expect(swings).toHaveLength(DRIVERS.length);
    expect(swings[0]!.id).toBe("growth_pos");
    for (let k = 1; k < swings.length; k++) expect(Math.abs(swings[k - 1]!.gmSwing)).toBeGreaterThanOrEqual(Math.abs(swings[k]!.gmSwing));
    const late = swings.find((s) => s.id === "days_late")!;
    expect(late.gmSwing).toBeCloseTo(0);
    expect(base.sales).toBeCloseTo(7200);
  });

  it("keeps saved values over measured ones, in order", () => {
    const i = input();
    const merged = mergeAssumptions(i.measured, [{ driver: "discount", worst: 0.05, base: 0.2, best: 0.1, updatedAt: null, updatedBy: "Lewis" }, { driver: "nope", worst: 0, base: 0, best: 0, updatedAt: null, updatedBy: null }]);
    // Lower discount is better: best is the smallest.
    expect(merged.discount).toMatchObject({ worst: 0.2, base: 0.1, best: 0.05, pinned: true, updatedBy: "Lewis" });
    expect(merged.instock.pinned).toBe(false);
    expect(ordered(DRIVER.instock, { worst: 0.9, base: 0.8, best: 2 })).toEqual({ worst: 0.8, base: 0.9, best: 1 });
  });

  it("reads typed values in the units people use", () => {
    expect(toInput(DRIVER.growth_pos, 0.178)).toBe("17.8");
    expect(fromInput(DRIVER.growth_pos, "17.8%")).toBeCloseTo(0.178);
    expect(toInput(DRIVER.conversion, 0.0063)).toBe("0.63");
    expect(fromInput(DRIVER.days_late, "9")).toBe(9);
    expect(fromInput(DRIVER.instock, "")).toBeNull();
    expect(fromInput(DRIVER.instock, "150")).toBe(1);
  });

  it("leaves a driver nobody measured out of the result", () => {
    const i = input();
    i.measured.conversion = { value: null, worst: 0, base: 0, best: 0, basis: "Not yet" };
    const v = valuesFor(measuredAssumptions(i.measured), "best");
    const r = forecast(i, v);
    const without = forecast(i, { ...v, conversion: 0.5 });
    expect(r.totals.sales).toBeCloseTo(without.totals.sales);
  });
});
