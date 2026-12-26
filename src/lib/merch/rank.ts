import { engagementCounts, engagementFor, pct } from "./engagement";
import { regionFor } from "./regions";
import type { RuleId } from "./rules";
import type { Block, Call, EngagementBucket, EngagementSignal, MerchItem, MerchOverride, MerchPolicy, Ranking, RankedItem, Region, SaleBucket } from "./types";

/** How far a rule lifts a style's score; selling alone scores up to about 1. */
const UNDER_SEEN_LIFT = 0.5;
const FRONT_DOOR_LIFT = 0.35;
/** A region still winning new customers: under this share of its orders come from returning ones. */
export const NEW_REGION_SHARE = 0.4;
const RISING_LIFT = 0.25;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Weight of a sale that is ageHours old: 1 now, a half after one half-life, a quarter after two. */
export function decay(ageHours: number, halfLifeHours: number) {
  return Math.pow(0.5, Math.max(0, ageHours) / Math.max(1, halfLifeHours));
}

/** "4 min ago", "3 h ago", "2 days ago". */
export function ago(at: Date, now: Date) {
  const ms = Math.max(0, now.getTime() - at.getTime());
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min ago`;
  if (ms < DAY) return `${Math.round(ms / HOUR)} h ago`;
  const days = Math.round(ms / DAY);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

type Stats = {
  regionalHeat: number;
  nationalHeat: number;
  regionalUnits24h: number;
  regionalUnits7d: number;
  nationalUnits7d: number;
  lastSoldInRegion: Date | null;
};

function salesStats(sales: SaleBucket[], regions: Region[], region: Region | null, policy: MerchPolicy, now: Date) {
  const stats = new Map<string, Stats>();
  const regionOf = new Map<string | null, string | null>();
  for (const sale of sales) {
    if (sale.units <= 0) continue;
    let s = stats.get(sale.key);
    if (!s) {
      s = { regionalHeat: 0, nationalHeat: 0, regionalUnits24h: 0, regionalUnits7d: 0, nationalUnits7d: 0, lastSoldInRegion: null };
      stats.set(sale.key, s);
    }
    const ageHours = (now.getTime() - sale.lastAt.getTime()) / HOUR;
    const weight = sale.units * decay(ageHours, policy.halfLifeHours);
    s.nationalHeat += weight;
    if (ageHours <= 24 * 7) s.nationalUnits7d += sale.units;

    if (!regionOf.has(sale.regionCode)) regionOf.set(sale.regionCode, regionFor(sale.regionCode, regions)?.code ?? null);
    const inRegion = region === null || regionOf.get(sale.regionCode) === region.code;
    if (!inRegion) continue;
    s.regionalHeat += weight;
    if (ageHours <= 24) s.regionalUnits24h += sale.units;
    if (ageHours <= 24 * 7) s.regionalUnits7d += sale.units;
    if (!s.lastSoldInRegion || sale.lastAt > s.lastSoldInRegion) s.lastSoldInRegion = sale.lastAt;
  }
  return stats;
}

/** The most specific override wins: this region and colour, this region, every region and this colour, every region. */
export function overrideFor(item: MerchItem, overrides: MerchOverride[], region: Region | null): MerchOverride | null {
  let best: MerchOverride | null = null;
  let bestRank = -1;
  for (const o of overrides) {
    if (o.productId !== item.productId) continue;
    if (o.color !== "" && o.color !== item.color) continue;
    if (o.regionCode !== null && o.regionCode !== region?.code) continue;
    const rank = (o.regionCode !== null ? 2 : 0) + (o.color !== "" ? 1 : 0);
    if (rank > bestRank) {
      best = o;
      bestRank = rank;
    }
  }
  return best;
}

export function newness(item: MerchItem, policy: MerchPolicy, now: Date) {
  if (item.launchedAt) {
    const days = (now.getTime() - item.launchedAt.getTime()) / DAY;
    return days < 0 ? 1 : days < policy.newDays ? 1 - days / policy.newDays : 0;
  }
  return item.taggedNew ? 1 : 0;
}

/** Null when nothing sold in four weeks. */
export function coverWeeks(item: MerchItem): number | null {
  return item.weeklyUnits > 0 ? item.unitsTotal / item.weeklyUnits : null;
}

/**
 * The stock promise: a style is held back from the top, and any push
 * withdrawn, when a shopper might land on it and not find their size. That is
 * too few sizes online, a key size out, too few units, or under three weeks
 * of cover at the current rate of sale.
 */
export function stockGuard(item: MerchItem, policy: MerchPolicy): string | null {
  const sizeShare = item.sizesTotal > 0 ? item.sizesOnline / item.sizesTotal : 0;
  if (sizeShare < policy.minSizeShare) {
    return item.sizesTotal > 1 ? `only ${item.sizesOnline} of ${item.sizesTotal} sizes online` : "out of stock online";
  }
  const keyOut = item.keySizesOut ?? [];
  if (keyOut.length) return `${keyOut.length === 1 ? "key size" : "key sizes"} ${keyOut.join(", ")} out online`;
  if (item.unitsOnline < policy.minUnits) return `${item.unitsOnline} ${item.unitsOnline === 1 ? "unit" : "units"} online`;
  const cover = coverWeeks(item);
  if (policy.promiseCoverWeeks > 0 && cover !== null && cover < policy.promiseCoverWeeks) {
    return `${cover < 1 ? "under a week" : `${Math.floor(cover)} ${Math.floor(cover) === 1 ? "week" : "weeks"}`} of cover left`;
  }
  return null;
}

type Work = Omit<RankedItem, "position" | "block" | "reason" | "badge" | "flags" | "rules"> & {
  block: Block | null;
  /** The style family's front-door score, when the rule applies here. */
  frontDoor: number | null;
  /** Its family brings first-time buyers back, whether or not the rule is on: refill it first. */
  isFrontDoor: boolean;
  guard: string | null;
  fresh: number;
  flags: string[];
};

/**
 * Ranks every item for one region (null for everywhere).
 *
 * Order on the page: pins, then the styles that sold in the region most
 * recently (a sale puts a style in the first of these places at once), then
 * the rest by score with a style that needs clearing in every Nth place, then
 * buried styles, then styles the stock guard holds back. Hidden styles are
 * listed last and never reach the site.
 *
 * Rules (see rules.ts) set the rest, in order, and each style records the
 * rule that placed it. Online engagement, when there is any, also adds
 * add-to-cart intent to the score.
 */
export function rankRegion(args: {
  items: MerchItem[];
  sales: SaleBucket[];
  overrides: MerchOverride[];
  regions: Region[];
  region: Region | null;
  policy: MerchPolicy;
  now: Date;
  engagement?: EngagementBucket[];
  /** From the Marketing tab: front-door scores by product, and each region's share of orders from returning customers. */
  frontDoors?: FrontDoors;
}): Ranking {
  const { items, region, policy, now } = args;
  const on = (id: RuleId) => policy.rules?.[id] !== false;
  const stats = salesStats(args.sales, args.regions, region, policy, now);
  const { engagement, signals } = engagementFor(engagementCounts(args.engagement ?? [], args.regions, region, now), policy.minViews);
  let maxAdds = 0;
  for (const e of engagement.values()) maxAdds = Math.max(maxAdds, e.adds);
  const ew = Math.max(0, policy.engagementWeight);
  const empty: Stats = { regionalHeat: 0, nationalHeat: 0, regionalUnits24h: 0, regionalUnits7d: 0, nationalUnits7d: 0, lastSoldInRegion: null };
  let maxRegional = 0;
  let maxNational = 0;
  for (const s of stats.values()) {
    maxRegional = Math.max(maxRegional, s.regionalHeat);
    maxNational = Math.max(maxNational, s.nationalHeat);
  }

  const work: Work[] = items.map((item) => {
    const s = stats.get(item.key) ?? empty;
    const fresh = newness(item, policy, now);
    const override = overrideFor(item, args.overrides, region);
    const e = engagement.get(item.key) ?? null;
    const sig = signals.get(item.key) ?? [];
    let score =
      policy.regionalWeight * (maxRegional > 0 ? s.regionalHeat / maxRegional : 0) +
      policy.nationalWeight * (maxNational > 0 ? s.nationalHeat / maxNational : 0) +
      policy.newnessWeight * fresh +
      ew * (e && maxAdds > 0 ? e.adds / maxAdds : 0);
    if (on("under_seen") && sig.includes("under_seen")) score += UNDER_SEEN_LIFT;
    if (on("rising") && sig.includes("rising")) score += RISING_LIFT;
    const door = frontDoorFor(item, region, args.frontDoors, on("front_door"));
    if (door !== null) score += FRONT_DOOR_LIFT;
    if (override?.action === "push") score += 1;
    return {
      item,
      ...s,
      score,
      fresh,
      coverWeeks: coverWeeks(item),
      override,
      engagement: e,
      signals: sig,
      guard: on("stock_guard") ? stockGuard(item, policy) : null,
      frontDoor: door,
      isFrontDoor: args.frontDoors?.lifts.has(item.productId) ?? false,
      call: "hold" as Call,
      block: null,
      rule: null,
      flags: [],
    };
  });

  // Calls, by the first rule that fits. "Selling fastest" goes to the hottest share of styles that sell and are in stock.
  const selling = work
    .filter((w) => !w.guard && (w.regionalHeat > 0 || w.nationalHeat > 0))
    .sort((a, b) => b.score - a.score);
  const pushKeys = new Set(on("selling") ? selling.slice(0, Math.ceil(selling.length * policy.pushShare)).map((w) => w.item.key) : []);
  const fits = (w: Work, id: RuleId) => on(id) && w.signals.includes(id as EngagementSignal);
  for (const w of work) {
    const overstocked = w.fresh === 0 && (w.coverWeeks === null ? w.item.unitsTotal > 0 : w.coverWeeks > policy.clearCoverWeeks);
    if (w.guard) [w.call, w.rule] = ["pull", "stock_guard"];
    else if (w.override?.action === "push") w.call = "push";
    else if (w.frontDoor !== null) [w.call, w.rule] = ["push", "front_door"];
    else if (fits(w, "looked_not_bought")) [w.call, w.rule] = [overstocked && on("clearing") ? "clear" : "hold", "looked_not_bought"];
    else if (fits(w, "under_seen")) [w.call, w.rule] = ["push", "under_seen"];
    else if (fits(w, "rising")) [w.call, w.rule] = ["push", "rising"];
    else if (pushKeys.has(w.item.key)) [w.call, w.rule] = ["push", "selling"];
    else if (on("clearing") && overstocked) [w.call, w.rule] = ["clear", "clearing"];
    else w.call = "hold";
  }

  // Blocks. A merchandiser's own call comes first, then the rules in order.
  const windowStart = now.getTime() - policy.justSoldHours * HOUR;
  for (const w of work) {
    const action = w.override?.action;
    if (action === "hide") w.block = "hidden";
    else if (action === "pin") w.block = "pinned";
    else if (w.guard) w.block = "pulled";
    else if (action === "bury") w.block = "buried";
  }
  const recent = work
    .filter((w) => w.block === null && w.lastSoldInRegion && w.lastSoldInRegion.getTime() >= windowStart)
    .sort((a, b) => b.lastSoldInRegion!.getTime() - a.lastSoldInRegion!.getTime() || b.score - a.score);
  for (const w of recent.slice(0, on("just_sold") ? Math.max(0, policy.justSoldSlots) : 0)) {
    w.block = "just_sold";
    if (!w.override) w.rule = "just_sold";
  }
  for (const w of work) if (w.block === null && !w.override && w.rule === "looked_not_bought") w.block = "buried";
  for (const w of work) if (w.block === null) w.block = "ranked";

  const byScore = (a: Work, b: Work) =>
    b.score - a.score || b.nationalUnits7d - a.nationalUnits7d || a.item.title.localeCompare(b.item.title) || a.item.key.localeCompare(b.item.key);
  const inBlock = (block: Block) => work.filter((w) => w.block === block);

  const pinned = inBlock("pinned").sort((a, b) => a.override!.createdAt.getTime() - b.override!.createdAt.getTime());
  const justSold = inBlock("just_sold").sort(
    (a, b) => b.lastSoldInRegion!.getTime() - a.lastSoldInRegion!.getTime() || byScore(a, b),
  );
  const ranked: Work[] = [];
  const rankedAll = inBlock("ranked");
  if (policy.clearEvery > 0) {
    const main = rankedAll.filter((w) => w.call !== "clear").sort(byScore);
    // The most stock-heavy first; nothing sold in four weeks counts as the most.
    const clears = rankedAll
      .filter((w) => w.call === "clear")
      .sort((a, b) => (b.coverWeeks ?? Infinity) - (a.coverWeeks ?? Infinity) || b.item.unitsTotal - a.item.unitsTotal || byScore(a, b));
    while (main.length || clears.length) {
      const slot = ranked.length + 1;
      const next = (slot % policy.clearEvery === 0 && clears.length) || !main.length ? clears.shift() : main.shift();
      ranked.push(next!);
    }
  } else {
    ranked.push(...rankedAll.sort(byScore));
  }
  const ordered = [
    ...pinned,
    ...justSold,
    ...ranked,
    ...inBlock("buried").sort(byScore),
    ...inBlock("pulled").sort(byScore),
    ...inBlock("hidden").sort(byScore),
  ];

  const where = region ? `in ${region.name}` : "";
  let position = 0;
  const out: RankedItem[] = ordered.map((w) => {
    const block = w.block!;
    const flags = [...w.flags];
    if (w.guard && w.isFrontDoor) flags.push("First buyers come back: refill it first");
    if (block === "pinned" && w.guard) flags.push(`Pinned, but ${w.guard}`);
    if (w.override?.action === "push" && w.guard) flags.push(`Pushed by hand, held back: ${w.guard}`);
    if (block === "pulled" && w.lastSoldInRegion && w.lastSoldInRegion.getTime() >= windowStart) {
      flags.push(`Sold ${where ? where + " " : ""}${ago(w.lastSoldInRegion, now)}, held back: ${w.guard}`);
    }
    const soldRecently = !!w.lastSoldInRegion && w.lastSoldInRegion.getTime() >= windowStart;
    let badge: string | null = null;
    if (policy.showBadges && block !== "hidden" && block !== "pulled") {
      if ((block === "just_sold" || block === "pinned") && soldRecently) badge = region ? `Just sold in ${region.name}` : "Just sold";
      // "Trending" only for what sells; a style pushed for converting well isn't trending yet.
      else if (w.call === "push" && w.rule !== "under_seen" && (w.regionalUnits7d > 0 || !region)) badge = region ? `Trending in ${region.name}` : "Trending";
      else if (w.fresh > 0) badge = "New";
    }
    return {
      item: w.item,
      position: block === "hidden" ? 0 : ++position,
      block,
      call: w.call,
      score: Math.round(w.score * 1000) / 1000,
      regionalHeat: Math.round(w.regionalHeat * 100) / 100,
      nationalHeat: Math.round(w.nationalHeat * 100) / 100,
      regionalUnits24h: w.regionalUnits24h,
      regionalUnits7d: w.regionalUnits7d,
      nationalUnits7d: w.nationalUnits7d,
      lastSoldInRegion: w.lastSoldInRegion,
      coverWeeks: w.coverWeeks === null ? null : Math.round(w.coverWeeks * 10) / 10,
      override: w.override,
      engagement: w.engagement,
      signals: w.signals,
      // A merchandiser's own call is never put down to a rule.
      rule: w.override ? null : w.rule,
      rules: [
        ...(w.rule && !w.override ? [w.rule] : []),
        ...(policy.rules?.carted_not_bought !== false && w.signals.includes("carted_not_bought") ? (["carted_not_bought"] as RuleId[]) : []),
      ],
      reason: reasonFor(w, block, region, policy, now),
      badge,
      flags,
    };
  });
  return { region, generatedAt: now, items: out };
}

function reasonFor(w: Work, block: Block, region: Region | null, policy: MerchPolicy, now: Date): string {
  const where = region ? ` in ${region.name}` : "";
  const scope = w.override?.regionCode ? where : " everywhere";
  if (block === "hidden") return `Hidden from the site by hand${scope}`;
  if (block === "pinned") return `Pinned by hand${scope}`;
  if (block === "pulled") return `Held back: ${w.guard}${w.isFrontDoor ? ". Its first-time buyers come back more than most, so refill it first" : ""}`;
  const e = w.engagement;
  if (block === "buried" && w.rule === "looked_not_bought" && e) {
    return `Looked at, not bought: ${e.views} views${where}, ${pct(e.addRate)} added to cart. Buried until it converts`;
  }
  if (block === "buried") return `Buried by hand${scope}`;
  if (block === "just_sold") return `Sold${where} ${ago(w.lastSoldInRegion!, now)}`;
  if (w.override?.action === "push") return `Pushed by hand${scope}`;
  if (w.rule === "front_door" && w.frontDoor !== null) {
    return `First buyers come back: they return ${w.frontDoor.toFixed(2)}× as often as buyers like them, and${where} most orders are from new customers`;
  }
  if (w.rule === "under_seen" && e) {
    return `Converts, few see it: ${pct(e.buyRate)} of ${e.views} views${where} bought, ${pct(e.addRate)} added to cart`;
  }
  if (w.rule === "rising" && e) {
    return e.viewsBefore > 0
      ? `Interest rising: ${e.views} views${where} this week, up from ${e.viewsBefore}`
      : `Interest rising: ${e.views} views${where} this week, its first`;
  }
  if (w.call === "push") {
    if (region && w.regionalUnits24h > 0) return `Hot: ${w.regionalUnits24h} sold${where} in 24 h, ${w.nationalUnits7d} everywhere in 7 days`;
    if (region && w.regionalUnits7d > 0) return `Hot: ${w.regionalUnits7d} sold${where} in 7 days, ${w.nationalUnits7d} everywhere`;
    return region ? `Hot everywhere: ${w.nationalUnits7d} sold in 7 days` : `Hot: ${w.nationalUnits7d} sold in 7 days`;
  }
  if (w.call === "clear") {
    return w.coverWeeks === null
      ? `Needs clearing: nothing sold in 4 weeks, ${w.item.unitsTotal} units in stock`
      : `Needs clearing: ${Math.round(w.coverWeeks)} weeks of cover, more than ${policy.clearCoverWeeks}`;
  }
  if (w.fresh > 0 && w.item.launchedAt) {
    const days = Math.max(0, Math.round((now.getTime() - w.item.launchedAt.getTime()) / DAY));
    return `New: launched ${days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}`;
  }
  if (w.fresh > 0) return "New";
  if (e && w.signals.includes("carted_not_bought")) return `Carted, not bought: ${e.adds} added${where}, ${e.purchases} bought`;
  if (w.regionalUnits7d > 0) return `Steady: ${w.regionalUnits7d} sold${where} in 7 days`;
  return `No sales${where} in 7 days`;
}

/** What the storefront shows: one card per style, in stock online, never held back or hidden. */
export function railFrom(ranking: Ranking, count: number): RankedItem[] {
  const seen = new Set<string>();
  const out: RankedItem[] = [];
  for (const r of ranking.items) {
    if (r.block === "hidden" || r.block === "pulled" || r.item.unitsOnline <= 0) continue;
    if (seen.has(r.item.productId)) continue;
    seen.add(r.item.productId);
    out.push(r);
    if (out.length >= count) break;
  }
  return out;
}

export type FrontDoors = { lifts: Map<string, number>; returningShare: Map<string, number> };

/**
 * A front door counts only in a region still winning new customers, and only
 * with most of its sizes in stock online: pushing a style a shopper can't buy
 * in their size costs more than the order.
 */
function frontDoorFor(item: MerchItem, region: Region | null, doors: FrontDoors | undefined, on: boolean) {
  if (!on || !doors || !region) return null;
  const lift = doors.lifts.get(item.productId);
  const share = doors.returningShare.get(region.code);
  if (lift === undefined || share === undefined || share >= NEW_REGION_SHARE) return null;
  if (item.sizesTotal <= 0 || item.sizesOnline / item.sizesTotal < 0.8) return null;
  return lift;
}
