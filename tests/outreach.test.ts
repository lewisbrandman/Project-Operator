import { describe, expect, it } from "vitest";
import { auditPeriods } from "../src/lib/marketing/audit";
import { type CustomerHistory, purchaseMix, secondOrderPicks, secondOrderSchedule } from "../src/lib/marketing/customers";
import { keySizesFrom } from "../src/lib/merch/load";

const NOW = new Date("2026-12-18T12:00:00Z");
const WEEK = 7 * 86_400_000;
const day = (d: string) => new Date(`${d}T00:00:00Z`);

describe("customer-base audit", () => {
  it("sets this year beside last when there are two years, else the two halves of what there is", () => {
    const three = auditPeriods(NOW, new Date(NOW.getTime() - 156 * WEEK))!;
    expect(three).toMatchObject({ weeks: 52, priorWeeks: 52 });
    expect(three.current.to).toEqual(NOW);
    expect(three.previous.to).toEqual(three.current.from);
    expect(auditPeriods(NOW, new Date(NOW.getTime() - 60 * WEEK))).toMatchObject({ weeks: 26, priorWeeks: 8 });
    expect(auditPeriods(NOW, new Date(NOW.getTime() - 20 * WEEK))).toBeNull();
    expect(auditPeriods(NOW, null)).toBeNull();
  });
});

describe("outreach rules", () => {
  it("times the second-order messages from the brand's own gap", () => {
    expect(secondOrderSchedule({ nudgeDays: 24, lapseDays: 150 })).toEqual({ first: 24, second: 60, stop: 150, twoMessages: true });
    // Never closer than three weeks apart, and no second message past the lapse point.
    expect(secondOrderSchedule({ nudgeDays: 50, lapseDays: 120 })).toMatchObject({ first: 50, second: 71, twoMessages: true });
    expect(secondOrderSchedule({ nudgeDays: 40, lapseDays: 55 })).toMatchObject({ second: 61, twoMessages: false });
  });

  const line = (order_id: string, family: string, size: string, units: number, full = true) => ({
    order_id,
    family,
    title: family,
    product_id: `p-${family}`,
    size,
    units,
    deep: !full,
    full,
  });
  const history = (ref: string, ...days: string[][]): CustomerHistory => ({
    ref,
    days: days.map((ids, i) => ({ day: day(`2026-0${i + 1}-01`), amount: 100, channels: new Set(["online"]), region: "CA-ON", orderIds: ids })),
  });

  it("reads a customer's first order and how much they bought at full price", () => {
    const lines = new Map([
      ["o1", [line("o1", "polo", "M", 2), line("o1", "tee", "L", 1)]],
      ["o2", [line("o2", "short", "M", 1, false)]],
    ]);
    expect(purchaseMix(history("c1", ["o1"], ["o2"]), lines)).toEqual({ full_price_share: 0.75, first_full_price: true, first_family: "polo", first_size: "M" });
  });

  it("counts what customers bought second, by what they started with", () => {
    const lines = new Map<string, ReturnType<typeof line>[]>();
    const histories: CustomerHistory[] = [];
    for (let i = 0; i < 30; i++) {
      lines.set(`a${i}`, [line(`a${i}`, "polo", "M", 1)]);
      lines.set(`b${i}`, [line(`b${i}`, i < 20 ? "short" : "tee", "M", 1)]);
      histories.push(history(`c${i}`, [`a${i}`], [`b${i}`]));
    }
    lines.set("x", [line("x", "jacket", "L", 1)]);
    histories.push(history("one-order", ["x"]));
    const picks = secondOrderPicks(histories, lines);
    expect(picks.filter((p) => p.family === "polo")).toEqual([
      { family: "polo", rank: 1, next_family: "short", customers: 20, share: 0.6667, lift: 1 },
      { family: "polo", rank: 2, next_family: "tee", customers: 10, share: 0.3333, lift: 1 },
    ]);
    expect(picks.filter((p) => p.family === "*").map((p) => p.next_family)).toEqual(["short", "tee"]);
    expect(picks.some((p) => p.family === "jacket")).toBe(false);
  });

  it("ranks a style's next buys by how much more its buyers bought them than everyone did", () => {
    const lines = new Map<string, ReturnType<typeof line>[]>();
    const histories: CustomerHistory[] = [];
    // 40 polo starters: 15 buy a tee next, 25 a short. 60 others: 50 buy a short, 10 a tee.
    for (let i = 0; i < 100; i++) {
      const first = i < 40 ? "polo" : "cap";
      const next = i < 40 ? (i < 15 ? "tee" : "short") : i < 90 ? "short" : "tee";
      lines.set(`f${i}`, [line(`f${i}`, first, "M", 1)]);
      lines.set(`n${i}`, [line(`n${i}`, next, "M", 1)]);
      histories.push(history(`p${i}`, [`f${i}`], [`n${i}`]));
    }
    const polo = secondOrderPicks(histories, lines).filter((p) => p.family === "polo");
    // Shorts are bought more, but tees are what polo buyers buy far more than everyone: 15/40 vs 25/100.
    expect(polo.map((p) => p.next_family)).toEqual(["tee", "short"]);
    expect(polo[0]!.lift).toBe(1.5);
  });

  it("finds the key sizes: the fewest that make up 60% of a category's units", () => {
    const sizes = (units: Record<string, number>) => keySizesFrom(Object.entries(units).map(([size, u]) => ({ size, units: u })));
    expect([...sizes({ S: 10, M: 30, L: 28, XL: 20, XXL: 12 })]).toEqual(["M", "L", "XL"]);
    expect([...sizes({ OS: 40 })]).toEqual(["OS"]);
    expect(sizes({}).size).toBe(0);
  });
});
