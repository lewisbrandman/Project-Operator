import { describe, expect, it } from "vitest";
import { DEFAULT_FINANCE_POLICY, openToBuy } from "../src/lib/finance/otb";
import { daysBetween, isLate, onTimeRate, paymentsFor, poNumber } from "../src/lib/suppliers/logic";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("suppliers", () => {
  it("counts an order on time within three days of its due date", () => {
    expect(daysBetween(d("2026-01-01"), d("2026-01-31"))).toBe(30);
    expect(
      onTimeRate([
        { expectedAt: d("2026-03-01"), receivedAt: d("2026-03-03") },
        { expectedAt: d("2026-03-01"), receivedAt: d("2026-03-10") },
        { expectedAt: d("2026-03-01"), receivedAt: null },
      ]),
    ).toBe(0.5);
    expect(onTimeRate([])).toBeNull();
  });

  it("flags open orders past their due date", () => {
    const today = d("2026-12-18");
    expect(isLate({ status: "shipped", expectedAt: d("2026-12-10") }, today)).toBe(true);
    expect(isLate({ status: "received", expectedAt: d("2026-12-10") }, today)).toBe(false);
    expect(isLate({ status: "placed", expectedAt: d("2026-12-18") }, today)).toBe(false);
  });

  it("schedules the deposit at placing and the balance after shipping", () => {
    const po = { id: "1", number: "PO-26-0001", status: "in_production" as const, placedAt: d("2026-10-01"), exFactoryDate: d("2027-01-10"), shippedAt: null, expectedAt: d("2027-02-01"), value: 10_000 };
    expect(paymentsFor(po, { name: "Mill", depositPct: 30, balanceDays: 45 })).toEqual([
      { poId: "1", number: "PO-26-0001", supplier: "Mill", kind: "deposit", due: d("2026-10-01"), amount: 3000 },
      { poId: "1", number: "PO-26-0001", supplier: "Mill", kind: "balance", due: d("2027-02-24"), amount: 7000 },
    ]);
    expect(paymentsFor({ ...po, status: "cancelled" }, { name: "Mill", depositPct: 30, balanceDays: 45 })).toEqual([]);
    expect(poNumber(2026, 42)).toBe("PO-26-0042");
  });
});

describe("open-to-buy", () => {
  it("buys what the run rate needs to end the horizon at target cover", () => {
    const [tees, polos] = openToBuy(
      [
        { category: "Tees", weeklyCogs: 1000, stockCost: 8000, onOrderCost: 2000 },
        { category: "Polos", weeklyCogs: 500, stockCost: 20000, onOrderCost: 0 },
      ],
      DEFAULT_FINANCE_POLICY,
    );
    // Tees: sells 12,000 in 12 weeks, wants 12,000 left; has 10,000 → buy 14,000.
    expect(tees).toMatchObject({ plannedCogs: 12000, targetClosing: 12000, openToBuy: 14000, overBy: 0, coverWeeks: 10 });
    // Polos: 20,000 − 6,000 sold leaves 14,000 against a 6,000 target → 8,000 over-bought.
    expect(polos).toMatchObject({ openToBuy: 0, overBy: 8000, coverWeeks: 40 });
  });
});

describe("capital", () => {
  it("prices each way of funding the peak and builds the cheapest mix, ABL up to its borrowing base", async () => {
    const { DEFAULT_CAPITAL, cheapestMix, fundingOptions } = await import("@/lib/finance/capital");
    const c = { ...DEFAULT_CAPITAL, sofr: 4, ablSpread: 2, inventoryAdvance: 50, receivablesAdvance: 80, extraSupplierDays: 0 };
    // Borrowing base: 50% of $800K stock + 80% of $100K receivables = $480K.
    const options = fundingOptions(c, { inventory: 800_000, receivables: 100_000, annualCogs: 2_000_000 }, 600_000);
    const abl = options.find((o) => o.id === "abl")!;
    expect(abl.capacity).toBeCloseTo(480_000, 0);
    expect(abl.rate).toBeCloseTo(6, 5);
    expect(abl.cost).toBeCloseTo(480_000 * 0.06, 0);
    // Cheapest first: supplier terms (none here), bank ABL, then the non-bank ABL for the rest.
    const lenders = options.filter((o) => o.id !== "supplier_terms");
    const mix = cheapestMix(lenders, 600_000);
    expect(mix.parts.map((p) => p.id)).toEqual(["abl", "abl_nonbank"]);
    expect(mix.parts[1]!.amount).toBeCloseTo(120_000, 0);
    expect(mix.cost).toBeCloseTo(480_000 * 0.06 + 120_000 * 0.0825, 0);
    // A set facility limit caps it and charges the unused part.
    const capped = fundingOptions({ ...c, ablLimit: 700_000, unusedFee: 0.5 }, { inventory: 800_000, receivables: 100_000, annualCogs: 0 }, 300_000);
    const a2 = capped.find((o) => o.id === "abl")!;
    expect(a2.capacity).toBeCloseTo(480_000, 0);
    expect(a2.cost).toBeCloseTo(300_000 * 0.06 + 400_000 * 0.005, 0);
  });

  it("lets a brand with enough free cash fund the peak without borrowing", async () => {
    const { DEFAULT_CAPITAL, cheapestMix, fundingOptions } = await import("@/lib/finance/capital");
    const tied = { inventory: 800_000, receivables: 100_000, annualCogs: 0 };
    expect(fundingOptions(DEFAULT_CAPITAL, tied, 600_000).some((o) => o.id === "own_cash")).toBe(false);
    const c = { ...DEFAULT_CAPITAL, sofr: 4, ablSpread: 2, extraSupplierDays: 0, cashOnHand: 1_000_000, cashYield: 3.5 };
    const options = fundingOptions(c, tied, 600_000);
    const cash = options.find((o) => o.id === "own_cash")!;
    expect(cash).toMatchObject({ rate: 3.5, capacity: 1_000_000, funds: 600_000 });
    const mix = cheapestMix(options.filter((o) => o.id !== "supplier_terms"), 600_000);
    expect(mix.parts.map((p) => p.id)).toEqual(["own_cash"]);
    expect(mix.cost).toBeCloseTo(600_000 * 0.035, 0);
  });
});
