import { regionFor } from "./regions";
import type { Engagement, EngagementBucket, EngagementSignal, Region } from "./types";

/**
 * What counts as engagement with a style online, and what it says.
 *
 * The funnel, per style and colour, per region, over seven days:
 *   impressions (seen in a collection) → views (product page) → adds (to cart) → purchases.
 *
 * Rates only count once a style has enough views (policy.minViews) in the
 * place being ranked. Signals compare a style with the other judged styles in
 * the same place, so a quiet region is judged against itself, not against the
 * whole country.
 */

const DAY = 86_400_000;
const WEEK = 7 * DAY;

export const SIGNAL_TEXT: Record<EngagementSignal, { label: string; tone: "good" | "warn"; tip: string }> = {
  under_seen: { label: "Under-seen", tone: "good", tip: "Converts well but few shoppers see it: give it more room" },
  rising: { label: "Rising", tone: "good", tip: "Views well up on the week before" },
  looked_not_bought: { label: "Looked, not bought", tone: "warn", tip: "Lots of views, few adds: check price, photos, fit and sizes" },
  carted_not_bought: { label: "Carted, not bought", tone: "warn", tip: "Added to cart but rarely bought: check sizes and shipping; a cart-recovery email candidate" },
};

type Counts = { impressions: number; views: number; adds: number; purchases: number; viewsBefore: number };
const zero = (): Counts => ({ impressions: 0, views: 0, adds: 0, purchases: 0, viewsBefore: 0 });

/** Seven days of counts per item in one region (null for everywhere), plus views in the seven days before. */
export function engagementCounts(buckets: EngagementBucket[], regions: Region[], region: Region | null, now: Date) {
  const out = new Map<string, Counts>();
  const regionOf = new Map<string | null, string | null>();
  for (const b of buckets) {
    const age = now.getTime() - b.hour.getTime();
    if (age < -DAY || age >= 2 * WEEK) continue;
    if (region) {
      if (!regionOf.has(b.regionCode)) regionOf.set(b.regionCode, regionFor(b.regionCode, regions)?.code ?? null);
      if (regionOf.get(b.regionCode) !== region.code) continue;
    }
    let c = out.get(b.key);
    if (!c) out.set(b.key, (c = zero()));
    if (age >= WEEK) {
      c.viewsBefore += b.views;
      continue;
    }
    c.impressions += b.impressions;
    c.views += b.views;
    c.adds += b.adds;
    c.purchases += b.purchases;
  }
  return out;
}

const rate = (num: number, den: number) => (den > 0 ? num / den : null);

/** The value below which a share of the sorted values fall (nearest rank). */
export function quantile(values: number[], q: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

/** Rates and signals for every item with any engagement in the place ranked. */
export function engagementFor(counts: Map<string, Counts>, minViews: number) {
  const engagement = new Map<string, Engagement>();
  for (const [key, c] of counts) {
    engagement.set(key, {
      ...c,
      clickRate: rate(c.views, c.impressions),
      addRate: rate(c.adds, c.views),
      buyRate: rate(c.purchases, c.views),
      judged: c.views >= minViews,
    });
  }

  const judged = [...engagement.values()].filter((e) => e.judged);
  const addRates = judged.map((e) => e.addRate!);
  const views = judged.map((e) => e.views);
  const viewsMid = quantile(views, 0.5);
  const viewsHigh = quantile(views, 0.75);
  // Carted, not bought: well under half the usual share of adds that end in a purchase.
  const carted = judged.filter((e) => e.adds >= 10);
  const checkoutMid = quantile(carted.map((e) => e.purchases / e.adds), 0.5);
  const buyRates = judged.map((e) => e.buyRate!);
  const addMid = quantile(addRates, 0.5);
  const buyMid = quantile(buyRates, 0.5);


  const signals = new Map<string, EngagementSignal[]>();
  // Quartiles need a field to compare against.
  const enough = judged.length >= 8;
  for (const [key, e] of engagement) {
    const out: EngagementSignal[] = [];
    if (e.judged && enough) {
      // Converts: half as good again as the middle style at turning views into purchases, and no worse at adds, yet seen less than most.
      if (buyMid! > 0 && e.buyRate! >= 1.5 * buyMid! && e.addRate! >= addMid! && e.views <= viewsMid!) out.push("under_seen");
      // Among the most viewed, with half the middle style's adds or fewer, and no better than the middle at selling.
      if (e.views >= viewsHigh! && e.addRate! <= addMid! / 2 && e.buyRate! <= buyMid!) out.push("looked_not_bought");
      if (e.adds >= 10 && carted.length >= 8 && checkoutMid! > 0 && e.purchases / e.adds < checkoutMid! / 2) out.push("carted_not_bought");
    }
    const newcomer = e.viewsBefore < minViews / 2;
    if (newcomer ? e.views >= 2 * minViews : e.views >= 1.5 * e.viewsBefore && e.views >= minViews) out.push("rising");
    if (out.length) signals.set(key, out);
  }
  return { engagement, signals };
}

/** "6.1%" with one decimal under 10%, none above. */
export function pct(value: number | null) {
  if (value === null) return "–";
  const p = value * 100;
  return `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}
