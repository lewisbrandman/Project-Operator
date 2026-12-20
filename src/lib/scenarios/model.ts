/**
 * Best, base and worst case for the weeks ahead: one model that every tab feeds.
 *
 * Sales start from the same weeks last year (smoothed over three weeks), grown at
 * each channel's growth rate. Each tab's assumption then moves its part:
 * Allocation's store in-stock rate moves store sales, Merchandising's online
 * conversion moves online sales and its discount moves margin, Marketing's repeat
 * rate moves sales from returning customers, and Suppliers' days late moves when
 * stock on order arrives. The worst case puts every assumption at its worst at
 * once; the best case at its best.
 *
 * Pure: it runs on the server and in the browser while someone tries values.
 */
import { openToBuy, type OtbRow } from "../finance/otb";

export const CHANNELS = ["pos", "online", "wholesale"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { pos: "Stores", online: "Online", wholesale: "Wholesale" };

export type CaseName = "worst" | "base" | "best";
export const CASES: CaseName[] = ["worst", "base", "best"];
export const CASE_LABEL: Record<CaseName, string> = { worst: "Worst", base: "Base", best: "Best" };

export type TabId = "trading" | "allocation" | "merchandising" | "marketing" | "suppliers";
export const TABS: { id: TabId; label: string; href: string }[] = [
  { id: "trading", label: "Trading", href: "/trading" },
  { id: "allocation", label: "Allocation", href: "/allocation" },
  { id: "merchandising", label: "Merchandising", href: "/merchandising" },
  { id: "marketing", label: "Marketing", href: "/marketing" },
  { id: "suppliers", label: "Suppliers", href: "/suppliers" },
];

export type DriverId = "growth_pos" | "growth_online" | "growth_wholesale" | "instock" | "conversion" | "discount" | "repeat" | "days_late";

export type DriverDef = {
  id: DriverId;
  tab: TabId;
  label: string;
  /** pct: a share shown to one decimal; pct2: a small share shown to two; days. */
  unit: "pct" | "pct2" | "days";
  higherIsBetter: boolean;
  min: number;
  max: number;
  /** What the tab measures. */
  measures: string;
  /** What it moves in the forecast. */
  moves: string;
};

export const DRIVERS: DriverDef[] = [
  {
    id: "growth_pos", tab: "trading", label: "Store sales growth on last year", unit: "pct", higherIsBetter: true, min: -0.9, max: 3,
    measures: "Store sales in the last 13 weeks against the same weeks last year",
    moves: "Store sales: the same weeks last year, grown at this rate",
  },
  {
    id: "growth_online", tab: "trading", label: "Online sales growth on last year", unit: "pct", higherIsBetter: true, min: -0.9, max: 3,
    measures: "Online sales in the last 13 weeks against the same weeks last year",
    moves: "Online sales: the same weeks last year, grown at this rate",
  },
  {
    id: "growth_wholesale", tab: "trading", label: "Wholesale growth on last year", unit: "pct", higherIsBetter: true, min: -0.9, max: 3,
    measures: "Wholesale sales in the last 13 weeks against the same weeks last year",
    moves: "Wholesale sales: the same weeks last year, grown at this rate",
  },
  {
    id: "instock", tab: "allocation", label: "Store in-stock rate", unit: "pct", higherIsBetter: true, min: 0.2, max: 1,
    measures: "Share of the sizes each store carries that have stock today",
    moves: "Store sales, in proportion: a size that is out loses its sale",
  },
  {
    id: "conversion", tab: "merchandising", label: "Online conversion", unit: "pct2", higherIsBetter: true, min: 0.0001, max: 0.25,
    measures: "Orders per product view in the last four weeks, from the Operator pixel",
    moves: "Online sales, in proportion",
  },
  {
    id: "discount", tab: "merchandising", label: "Average discount, stores and online", unit: "pct", higherIsBetter: false, min: 0, max: 0.8,
    measures: "How far below full price stores and online sold in the last 13 weeks",
    moves: "Gross margin in stores and online",
  },
  {
    id: "repeat", tab: "marketing", label: "Customers back within a year", unit: "pct", higherIsBetter: true, min: 0.01, max: 0.95,
    measures: "Share of customers who placed a second order within 365 days of their first",
    moves: "Sales from returning customers, in proportion",
  },
  {
    id: "days_late", tab: "suppliers", label: "Days late per delivery", unit: "days", higherIsBetter: false, min: 0, max: 120,
    measures: "Average days late of purchase orders received in the last year",
    moves: "When stock on order arrives: stock at the end and open to buy",
  },
];
export const DRIVER = Object.fromEntries(DRIVERS.map((d) => [d.id, d])) as Record<DriverId, DriverDef>;

export type DriverValues = { worst: number; base: number; best: number };
/** What a tab measures: the value, a worst and best found from its own results, and how they were found. */
/** A measured assumption; `seasons` holds its value in each past season measured, when worst and best come from them. */
export type Measured = DriverValues & { value: number | null; basis: string; seasons?: { season: string; value: number }[] };

/** How the base case's method would have done: its forecast at a season's start against what sold. */
export type SeasonCheck = { season: string; weeks: number; forecast: number; actual: number };
export type Assumption = DriverValues & { pinned: boolean; updatedAt: string | null; updatedBy: string | null };
export type Assumptions = Record<DriverId, Assumption>;

export type Receipt = { category: string; expectedAt: string; cost: number };

export type ForecastInput = {
  today: string;
  horizonWeeks: number;
  targetCoverWeeks: number;
  /** Full weeks so far, oldest first; sales in CHANNELS order; stock at cost at the start of the week when it was recorded. */
  history: { weekStart: string; sales: number[]; cogs: number; stockCost: number | null }[];
  /** The weeks ahead, starting this week: each channel's starting point before growth. */
  future: { weekStart: string; start: number[] }[];
  /** Per channel: the same weeks last year, or the last eight weeks' average when there is no last year. */
  method: Record<Channel, "last_year" | "run_rate">;
  /** Sales in the same weeks last year, all channels. */
  lastYearTotal: number;
  /** Past seasons, oldest first: the base method's forecast for their first weeks against the actual. */
  seasonChecks?: SeasonCheck[];
  /** Cost of goods over full-price value, stores and online. */
  retailCostRatio: number;
  wholesaleMargin: number;
  /** Share of store and online sales from customers on their second order or later. */
  returningShare: number;
  categories: { category: string; weeklyCogs: number; stockCost: number }[];
  receipts: Receipt[];
  measured: Record<DriverId, Measured>;
};

export type ForecastWeek = { weekStart: string; sales: number[]; total: number; gm: number; gmPct: number | null; cogs: number; stockCost: number };
export type Totals = {
  sales: number;
  gm: number;
  gmPct: number | null;
  closingStock: number;
  /** The first week whose selling would use up every unit in stock, if any. */
  stockOutWeek: string | null;
  openToBuy: number;
  overBought: number;
  vsLastYear: number | null;
};
export type ForecastResult = { weeks: ForecastWeek[]; totals: Totals; otb: OtbRow[] };

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Puts the three values in order: worst, then base, then best, by the driver's direction. */
export function ordered(def: DriverDef, v: DriverValues): DriverValues {
  const [a, b, c] = [v.worst, v.base, v.best].map((x) => clamp(x, def.min, def.max)).sort((x, y) => x - y) as [number, number, number];
  return def.higherIsBetter ? { worst: a, base: b, best: c } : { worst: c, base: b, best: a };
}

/** What every tab measures, before anyone sets a value. */
export function measuredAssumptions(measured: Record<DriverId, Measured>): Assumptions {
  return Object.fromEntries(
    DRIVERS.map((d) => {
      const m = measured[d.id];
      return [d.id, { ...ordered(d, m), pinned: false, updatedAt: null, updatedBy: null }];
    }),
  ) as Assumptions;
}

/** Saved values win; a driver nobody set follows its tab. */
export function mergeAssumptions(
  measured: Record<DriverId, Measured>,
  saved: { driver: string; worst: number; base: number; best: number; updatedAt: string | null; updatedBy: string | null }[],
): Assumptions {
  const out = measuredAssumptions(measured);
  for (const row of saved) {
    const def = DRIVER[row.driver as DriverId];
    if (!def) continue;
    out[def.id] = { ...ordered(def, row), pinned: true, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
  }
  return out;
}

export function valuesFor(assumptions: Record<DriverId, DriverValues>, which: CaseName): Record<DriverId, number> {
  return Object.fromEntries(DRIVERS.map((d) => [d.id, assumptions[d.id][which]])) as Record<DriverId, number>;
}

/** The forecast with one value for each driver. */
export function forecast(input: ForecastInput, v: Record<DriverId, number>): ForecastResult {
  const ratio = (id: DriverId) => {
    const ref = input.measured[id].value;
    return ref && ref > 0 ? v[id] / ref : 1;
  };
  const repeatRef = input.measured.repeat.value;
  const repeat = repeatRef && repeatRef > 0 ? 1 + input.returningShare * (v.repeat / repeatRef - 1) : 1;
  const growth = [1 + v.growth_pos, 1 + v.growth_online, 1 + v.growth_wholesale];
  const lift = [ratio("instock") * repeat, ratio("conversion") * repeat, 1];
  const retailMargin = 1 - input.retailCostRatio / (1 - clamp(v.discount, 0, 0.95));

  const first = new Date(input.future[0]?.weekStart ?? input.today).getTime();
  const today = new Date(input.today).getTime();
  const H = input.future.length;
  const arrivalWeek = (r: Receipt) => {
    const arrives = Math.max(new Date(r.expectedAt).getTime() + v.days_late * DAY, today);
    return Math.max(0, Math.floor((arrives - first) / WEEK));
  };
  const inWeek = new Array<number>(H).fill(0);
  const onOrder = new Map<string, number>();
  for (const r of input.receipts) {
    const w = arrivalWeek(r);
    if (w >= H) continue;
    inWeek[w]! += r.cost;
    onOrder.set(r.category, (onOrder.get(r.category) ?? 0) + r.cost);
  }

  let stock = input.categories.reduce((a, c) => a + c.stockCost, 0);
  let stockOutWeek: string | null = null;
  const weeks: ForecastWeek[] = input.future.map((f, w) => {
    const sales = f.start.map((s, i) => Math.max(0, s * growth[i]! * lift[i]!));
    const total = sales.reduce((a, b) => a + b, 0);
    const gm = (sales[0]! + sales[1]!) * retailMargin + sales[2]! * input.wholesaleMargin;
    const cogs = total - gm;
    stock += inWeek[w]! - cogs;
    if (stock <= 0 && !stockOutWeek && cogs > 0) stockOutWeek = f.weekStart;
    stock = Math.max(0, stock);
    return { weekStart: f.weekStart, sales, total, gm, gmPct: total > 0 ? gm / total : null, cogs, stockCost: stock };
  });

  const planned = weeks.reduce((a, w) => a + w.cogs, 0);
  const trailing = input.categories.reduce((a, c) => a + c.weeklyCogs, 0) * H;
  const k = trailing > 0 ? planned / trailing : 1;
  const categories = [...input.categories];
  for (const cat of onOrder.keys()) if (!categories.some((c) => c.category === cat)) categories.push({ category: cat, weeklyCogs: 0, stockCost: 0 });
  const otb = openToBuy(
    categories.map((c) => ({ category: c.category, weeklyCogs: c.weeklyCogs * k, stockCost: c.stockCost, onOrderCost: onOrder.get(c.category) ?? 0 })),
    { horizonWeeks: H, targetCoverWeeks: input.targetCoverWeeks },
  );

  const sales = weeks.reduce((a, w) => a + w.total, 0);
  const gm = weeks.reduce((a, w) => a + w.gm, 0);
  return {
    weeks,
    otb,
    totals: {
      sales,
      gm,
      gmPct: sales > 0 ? gm / sales : null,
      closingStock: weeks.at(-1)?.stockCost ?? stock,
      stockOutWeek,
      openToBuy: otb.reduce((a, r) => a + r.openToBuy, 0),
      overBought: otb.reduce((a, r) => a + r.overBy, 0),
      vsLastYear: input.lastYearTotal > 0 ? sales / input.lastYearTotal - 1 : null,
    },
  };
}

export function runCases(input: ForecastInput, assumptions: Record<DriverId, DriverValues>): Record<CaseName, ForecastResult> {
  return {
    worst: forecast(input, valuesFor(assumptions, "worst")),
    base: forecast(input, valuesFor(assumptions, "base")),
    best: forecast(input, valuesFor(assumptions, "best")),
  };
}

export type Swing = { id: DriverId; worst: Totals; best: Totals; gmSwing: number; salesSwing: number; otbSwing: number };

/** Each driver at its worst and best with every other at base: what moves the result most. */
export function sensitivity(input: ForecastInput, assumptions: Record<DriverId, DriverValues>, base?: ForecastResult): { base: Totals; swings: Swing[] } {
  const baseValues = valuesFor(assumptions, "base");
  const baseTotals = (base ?? forecast(input, baseValues)).totals;
  const swings = DRIVERS.map((d) => {
    const worst = forecast(input, { ...baseValues, [d.id]: assumptions[d.id].worst }).totals;
    const best = forecast(input, { ...baseValues, [d.id]: assumptions[d.id].best }).totals;
    return {
      id: d.id,
      worst,
      best,
      gmSwing: best.gm - worst.gm,
      salesSwing: best.sales - worst.sales,
      otbSwing: best.openToBuy - worst.openToBuy,
    };
  });
  swings.sort((a, b) => Math.abs(b.gmSwing) - Math.abs(a.gmSwing) || Math.abs(b.otbSwing) - Math.abs(a.otbSwing));
  return { base: baseTotals, swings };
}

// --- Showing and typing values ----------------------------------------------------

export function fmtDriver(def: DriverDef, v: number, opts: { signed?: boolean } = {}) {
  if (def.unit === "days") return `${Math.round(v)} day${Math.round(v) === 1 ? "" : "s"}`;
  const pct = v * 100;
  const text = pct.toFixed(def.unit === "pct2" ? 2 : 1);
  return `${opts.signed && pct > 0 ? "+" : ""}${text}%`;
}

/** The number a person types: percentages as percent, days as days. */
export function toInput(def: DriverDef, v: number) {
  if (def.unit === "days") return String(Math.round(v));
  return String(Number((v * 100).toFixed(def.unit === "pct2" ? 2 : 1)));
}

export function fromInput(def: DriverDef, text: string): number | null {
  const n = Number(text.replace(/[%\s,]/g, ""));
  if (!Number.isFinite(n) || text.trim() === "") return null;
  return clamp(def.unit === "days" ? n : n / 100, def.min, def.max);
}

export function inputStep(def: DriverDef) {
  return def.unit === "days" ? 1 : def.unit === "pct2" ? 0.01 : 0.5;
}

export function signedGrowth(def: DriverDef) {
  return def.id.startsWith("growth_");
}
