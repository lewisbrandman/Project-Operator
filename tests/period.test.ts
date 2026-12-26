import { describe, expect, it } from "vitest";
import { periodLabel, periodParams, resolvePeriod } from "../src/lib/trading/period";

// Saturday 26 December 2026; last full week is Mon 14 to Sun 20 December.
const now = new Date("2026-12-26T05:00:00Z");

describe("best sellers time frame", () => {
  it("defaults to the last full week", () => {
    const p = resolvePeriod({}, now);
    expect(p).toMatchObject({ code: "1w", from: "2026-12-14", to: "2026-12-20", days: 7 });
    expect(periodLabel(p, now)).toBe("Dec 14 to Dec 20");
    expect(periodParams(p)).toEqual({});
  });

  it("counts months as whole weeks ending last Sunday", () => {
    expect(resolvePeriod({ period: "1m" }, now)).toMatchObject({ from: "2026-11-23", to: "2026-12-20", days: 28 });
    expect(resolvePeriod({ period: "3m" }, now)).toMatchObject({ days: 91, to: "2026-12-20" });
    const year = resolvePeriod({ period: "12m" }, now);
    expect(year).toMatchObject({ from: "2025-12-22", to: "2026-12-20", days: 364 });
    expect(periodLabel(year, now)).toBe("Dec 22, 2025 to Dec 20, 2026");
    expect(periodParams(year)).toEqual({ period: "12m" });
  });

  it("takes custom dates, in either order, up to today", () => {
    const p = resolvePeriod({ period: "custom", from: "2026-12-31", to: "2026-11-01" }, now);
    expect(p).toMatchObject({ code: "custom", from: "2026-11-01", to: "2026-12-26", days: 56 });
    expect(periodParams(p)).toEqual({ period: "custom", from: "2026-11-01", to: "2026-12-26" });
    expect(resolvePeriod({ period: "custom", from: "2026-12-01", to: "2026-12-01" }, now).days).toBe(1);
  });

  it("falls back to 1 week for anything it can't read", () => {
    expect(resolvePeriod({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, now).code).toBe("1w");
    expect(resolvePeriod({ period: "custom" }, now).code).toBe("1w");
    expect(resolvePeriod({ period: "5y" }, now).code).toBe("1w");
  });

  it("keeps a custom frame to three years", () => {
    expect(resolvePeriod({ period: "custom", from: "2015-01-01", to: "2026-12-20" }, now).days).toBe(1096);
  });
});
