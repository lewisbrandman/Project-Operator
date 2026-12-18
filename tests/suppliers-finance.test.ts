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
