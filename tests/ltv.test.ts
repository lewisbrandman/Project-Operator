import { describe, expect, it } from "vitest";
import {
  type BgNbd,
  expectedOrders,
  expectedSpend,
  fitBgNbd,
  fitGammaGamma,
  hyp2f1,
  lnGamma,
  pAlive,
  rfmFrom,
  spendFrequencyCorrelation,
  type Rfm,
} from "../src/lib/marketing/ltv";
import { customerNumber, frontDoorCall, inHoldout, secondOrderWindows, segmentFor } from "../src/lib/marketing/customers";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gamma(shape, scale) by Marsaglia and Tsang. */
function gamma(rand: () => number, shape: number, scale: number): number {
  if (shape < 1) return gamma(rand, shape + 1, scale) * Math.pow(rand(), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      const u1 = rand() || 1e-12;
      const u2 = rand();
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rand();
    if (Math.log(u || 1e-12) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v * scale;
  }
}

/** Customers as the modified BG/NBD imagines them: each may stop after any order, the first included. */
function simulate(params: BgNbd, n: number, seed: number, holdout: number) {
  const rand = rng(seed);
  return Array.from({ length: n }, () => {
    const lambda = gamma(rand, params.r, 1 / params.alpha);
    const ga = gamma(rand, params.a, 1);
    const p = ga / (ga + gamma(rand, params.b, 1));
    const T = 8 + rand() * 18;
    let t = 0;
    let x = 0;
    let tx = 0;
    let later = 0;
    for (;;) {
      if (rand() < p) break;
      t += -Math.log(rand() || 1e-12) / lambda;
      if (t > T + holdout) break;
      if (t <= T) {
        x += 1;
        tx = t;
      } else later += 1;
    }
    return { x, tx, T, later };
  });
}

describe("customer lifetime value", () => {
  it("gets the special functions right", () => {
    expect(lnGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(lnGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 10);
    expect(lnGamma(0.1)).toBeCloseTo(2.252712651734206, 8);
    // ₂F₁(1, 1; 2; z) = −ln(1 − z) / z
    expect(hyp2f1(1, 1, 2, 0.6)).toBeCloseTo(-Math.log(0.4) / 0.6, 9);
  });

  it("recovers how many orders customers go on to place", () => {
    const truth: BgNbd = { r: 0.6, alpha: 9, a: 1.6, b: 5 };
    const people = simulate(truth, 4000, 7, 26);
    const fit = fitBgNbd(people);
    const predicted = people.reduce((s, c) => s + expectedOrders(fit, c, 26), 0);
    const actual = people.reduce((s, c) => s + c.later, 0);
    expect(Math.abs(predicted - actual) / actual).toBeLessThan(0.12);
    // The mean order rate, r / alpha, is what the data pin down best.
    expect(fit.r / fit.alpha).toBeGreaterThan((truth.r / truth.alpha) * 0.75);
    expect(fit.r / fit.alpha).toBeLessThan((truth.r / truth.alpha) * 1.33);

    // Customers who were predicted to be worth more did order more.
    const ranked = [...people].sort((p, q) => expectedOrders(fit, q, 26) - expectedOrders(fit, p, 26));
    const top = ranked.slice(0, 400).reduce((s, c) => s + c.later, 0);
    const bottom = ranked.slice(-400).reduce((s, c) => s + c.later, 0);
    expect(top).toBeGreaterThan(bottom * 4);
  });

  it("holds up when most customers stop early (a below 1)", () => {
    const truth: BgNbd = { r: 0.4, alpha: 6, a: 0.8, b: 2.5 };
    const people = simulate(truth, 3000, 11, 26);
    const actual = people.reduce((s, c) => s + c.later, 0);
    const atTruth = people.reduce((s, c) => s + expectedOrders(truth, c, 26), 0);
    expect(Math.abs(atTruth - actual) / actual).toBeLessThan(0.12);
  });

  it("lets a silent one-time buyer lapse, unlike plain BG/NBD", () => {
    const params: BgNbd = { r: 0.6, alpha: 9, a: 1.6, b: 5 };
    const recent = pAlive(params, { x: 0, tx: 0, T: 2 });
    const silent = pAlive(params, { x: 0, tx: 0, T: 26 });
    expect(silent).toBeLessThan(recent);
    expect(silent).toBeLessThan(1);
    // A regular who has gone quiet is less likely to be around than one who just bought.
    expect(pAlive(params, { x: 4, tx: 6, T: 26 })).toBeLessThan(pAlive(params, { x: 4, tx: 25, T: 26 }));
    expect(expectedOrders(params, { x: 4, tx: 25, T: 26 }, 52)).toBeGreaterThan(expectedOrders(params, { x: 0, tx: 0, T: 26 }, 52));
    expect(expectedOrders(params, { x: 2, tx: 10, T: 20 }, 0)).toBe(0);
  });

  it("shrinks order values toward the brand's and checks spend does not follow frequency", () => {
    const rand = rng(3);
    const people: Rfm[] = Array.from({ length: 600 }, () => {
      const x = 1 + Math.floor(rand() * 4);
      const own = gamma(rand, 6, 20); // this customer's usual order, about $120
      const orders = Array.from({ length: x }, () => gamma(rand, 4, own / 4));
      return { x, tx: 0, T: 0, repeatMean: orders.reduce((s, v) => s + v, 0) / x };
    });
    const gg = fitGammaGamma(people)!;
    expect(gg).not.toBeNull();
    const mean = (gg.p * gg.gamma) / (gg.q - 1);
    expect(mean).toBeGreaterThan(100);
    expect(mean).toBeLessThan(145);
    const big: Rfm = { x: 1, tx: 1, T: 2, repeatMean: 400 };
    expect(expectedSpend(gg, big, 0)).toBeLessThan(400);
    expect(expectedSpend(gg, big, 0)).toBeGreaterThan(mean);
    expect(expectedSpend(gg, { x: 0, tx: 0, T: 2, repeatMean: null }, 0)).toBeCloseTo(mean, 6);
    expect(Math.abs(spendFrequencyCorrelation(people)!)).toBeLessThan(0.15);
    expect(fitGammaGamma(people.slice(0, 10))).toBeNull();
  });

  it("reads recency and frequency from order days", () => {
    const d = (s: string, amount: number) => ({ day: new Date(`${s}T00:00:00Z`), amount });
    const rfm = rfmFrom([d("2026-07-15", 80), d("2026-07-01", 120), d("2026-08-12", 100)], new Date("2026-12-16T00:00:00Z"));
    expect(rfm.x).toBe(2);
    expect(rfm.tx).toBeCloseTo(6, 6);
    expect(rfm.T).toBeCloseTo(24, 6);
    expect(rfm.repeatMean).toBe(90);
  });

  it("judges one-time buyers against the brand's own second-order curve", () => {
    const w = secondOrderWindows([10, 20, 25, 30, 40, 45, 60, 80, 120, 200]);
    expect(w).toMatchObject({ p50: 40, p90: 120, nudgeDays: 40, lapseDays: 120 });
    // Thin or odd data still gives usable windows.
    expect(secondOrderWindows([])).toMatchObject({ nudgeDays: 45, lapseDays: 150 });
    expect(secondOrderWindows([2, 3, 4])).toMatchObject({ nudgeDays: 30, lapseDays: 60 });

    expect(segmentFor({ x: 0 }, 0.7, 12, w)).toBe("new");
    expect(segmentFor({ x: 0 }, 0.6, 70, w)).toBe("second_order_due");
    expect(segmentFor({ x: 0 }, 0.6, 200, w)).toBe("lapsed");
    expect(segmentFor({ x: 3 }, 0.8, 200, w)).toBe("active");
    expect(segmentFor({ x: 3 }, 0.35, 200, w)).toBe("at_risk");
    expect(segmentFor({ x: 3 }, 0.1, 200, w)).toBe("lapsed");
  });

  it("holds back a stable random share of each list", () => {
    const refs = Array.from({ length: 4000 }, (_, i) => `gid://shopify/Customer/${i}`);
    const held = refs.filter((r) => inHoldout("win_back", r, 15)).length / refs.length;
    expect(held).toBeGreaterThan(0.13);
    expect(held).toBeLessThan(0.17);
    expect(refs.map((r) => inHoldout("win_back", r, 15))).toEqual(refs.map((r) => inHoldout("win_back", r, 15)));
    // Lists draw their own holdouts, so the same customers are not always the ones left out.
    const both = refs.filter((r) => inHoldout("win_back", r, 15) && inHoldout("second_order", r, 15)).length / refs.length;
    expect(both).toBeLessThan(0.05);
    expect(customerNumber("gid://shopify/Customer/7001")).toBe("7001");
  });

  it("calls a front door only with enough buyers, and a weak one only when markdown brings them", () => {
    const base = { first_buyers: 240, lift: 1.3, vs_brand: 1.3, discounted_share: 0.1, units_first_full: 300, units_first_deep: 30, units_returning: 200 };
    expect(frontDoorCall(base)).toBe("front_door");
    expect(frontDoorCall({ ...base, first_buyers: 60 })).toBe("too_few");
    expect(frontDoorCall({ ...base, lift: 1.05 })).toBe("usual");
    const markdown = { ...base, lift: 0.95, vs_brand: 0.7, discounted_share: 0.75, units_first_full: 80, units_first_deep: 300, units_returning: 150 };
    expect(frontDoorCall(markdown)).toBe("weak_front_door");
    // Without the markdown it is simply a style whose buyers return less.
    expect(frontDoorCall({ ...markdown, discounted_share: 0.1 })).toBe("usual");
  });
});
