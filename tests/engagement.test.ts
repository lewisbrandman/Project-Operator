import { describe, expect, it } from "vitest";
import { engagementCounts, engagementFor, quantile } from "../src/lib/merch/engagement";
import { variantNumber } from "../src/lib/merch/events";
import { rankRegion } from "../src/lib/merch/rank";
import { largestMarkets, REGION_TARGET, regionsFromCodes, regionsToAdd } from "../src/lib/merch/regions";
import { DEFAULT_RULES } from "../src/lib/merch/rules";
import { DEFAULT_MERCH_POLICY, type EngagementBucket, type MerchItem, type MerchOverride, type MerchPolicy, type SaleBucket } from "../src/lib/merch/types";

const NOW = new Date("2026-12-18T15:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const REGIONS = regionsFromCodes(["CA-ON", "US-NY"]);
const ON = REGIONS.find((r) => r.code === "CA-ON")!;

function item(key: string, extra: Partial<MerchItem> = {}): MerchItem {
  return {
    key, productId: `p-${key}`, color: "Navy", title: `Style ${key}`, handle: `style-${key}`, category: "Tees", imageUrl: null,
    price: 58, variantGid: null, launchedAt: new Date("2026-03-01T00:00:00Z"), taggedNew: false,
    sizesTotal: 5, sizesOnline: 5, unitsOnline: 40, unitsTotal: 80, weeklyUnits: 10, ...extra,
  };
}
/** One week of engagement in Ontario, two days ago, plus optional views the week before. */
const week = (key: string, views: number, adds: number, purchases: number, viewsBefore = views): EngagementBucket[] => [
  { key, regionCode: "CA-ON", hour: hoursAgo(48), impressions: views * 15, views, adds, purchases },
  { key, regionCode: "CA-ON", hour: hoursAgo(24 * 9), impressions: 0, views: viewsBefore, adds: 0, purchases: 0 },
];

// Ten ordinary styles, then one of each story.
const plain = Array.from({ length: 10 }, (_, i) => `n${i}`);
const ENGAGEMENT: EngagementBucket[] = [
  ...plain.flatMap((k, i) => week(k, 300 + i * 20, 20 + i, 6)),
  ...week("gem", 120, 18, 8), // few views, many adds and purchases
  ...week("browsed", 2000, 20, 3), // many views, few adds
  ...week("carted", 400, 60, 1), // many adds, almost nothing bought
  ...week("riser", 600, 40, 10, 200), // views tripled
];
const ITEMS = [...plain, "gem", "browsed", "carted", "riser"].map((k) => item(k));
const sale = (key: string, regionCode: string | null, h: number, units = 1): SaleBucket => ({ key, regionCode, lastAt: hoursAgo(h), units });
const SALES = [...plain.map((k) => sale(k, "CA-ON", 30)), sale("browsed", "CA-ON", 30, 3)];
const rank = (policy: Partial<MerchPolicy> = {}, overrides: MerchOverride[] = [], sales = SALES) =>
  rankRegion({ items: ITEMS, sales, overrides, regions: REGIONS, region: ON, policy: { ...DEFAULT_MERCH_POLICY, ...policy }, now: NOW, engagement: ENGAGEMENT });
const find = (r: ReturnType<typeof rank>, key: string) => r.items.find((i) => i.item.key === key)!;

describe("online engagement", () => {
  it("counts seven days in the region and the views of the week before", () => {
    const counts = engagementCounts(
      [
        { key: "a", regionCode: "CA-ON", hour: hoursAgo(5), impressions: 100, views: 10, adds: 2, purchases: 1 },
        { key: "a", regionCode: "US-NY", hour: hoursAgo(5), impressions: 100, views: 50, adds: 5, purchases: 1 },
        { key: "a", regionCode: "CA-ON", hour: hoursAgo(24 * 8), impressions: 100, views: 7, adds: 1, purchases: 0 },
        { key: "a", regionCode: "CA-ON", hour: hoursAgo(24 * 20), impressions: 100, views: 99, adds: 9, purchases: 9 },
      ],
      REGIONS,
      ON,
      NOW,
    );
    expect(counts.get("a")).toEqual({ impressions: 100, views: 10, adds: 2, purchases: 1, viewsBefore: 7 });
    expect(engagementCounts([], REGIONS, null, NOW).size).toBe(0);
  });

  it("reads each style's story against the others in the same place", () => {
    const { engagement, signals } = engagementFor(engagementCounts(ENGAGEMENT, REGIONS, ON, NOW), 30);
    expect(engagement.get("gem")).toMatchObject({ views: 120, judged: true, addRate: 0.15 });
    expect(signals.get("gem")).toContain("under_seen");
    expect(signals.get("browsed")).toContain("looked_not_bought");
    expect(signals.get("carted")).toContain("carted_not_bought");
    expect(signals.get("riser")).toContain("rising");
    expect(plain.filter((k) => signals.has(k))).toEqual([]);
  });

  it("judges nothing until a style has enough views, and nothing without a field to compare", () => {
    const { engagement, signals } = engagementFor(engagementCounts(week("lonely", 25, 10, 5), REGIONS, ON, NOW), 30);
    expect(engagement.get("lonely")!.judged).toBe(false);
    expect(signals.size).toBe(0);
  });

  it("takes quantiles by nearest rank", () => {
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2);
    expect(quantile([4, 1, 3, 2], 0.75)).toBe(3);
    expect(quantile([], 0.5)).toBeNull();
  });

  it("reads variant ids as Shopify GIDs or plain numbers", () => {
    expect(variantNumber("gid://shopify/ProductVariant/4412")).toBe("4412");
    expect(variantNumber("4412")).toBe("4412");
    expect(variantNumber("gid://shopify/ProductVariant/abc")).toBeNull();
  });
});

describe("rules", () => {
  it("pushes a style that converts but few see, and says which rule did", () => {
    const r = rank();
    const gem = find(r, "gem");
    expect(gem).toMatchObject({ call: "push", rule: "under_seen", rules: ["under_seen"] });
    expect(gem.reason).toMatch(/^Converts, few see it: 6\.7% of 120 views in Ontario bought/);
    expect(gem.badge ?? "").not.toMatch(/Trending/);
    // It sold nothing, yet it ranks above every ordinary style that did.
    expect(gem.position).toBeLessThan(Math.min(...plain.map((k) => find(r, k).position)));
  });

  it("buries a style many look at but few add, and pushes rising interest", () => {
    const r = rank();
    expect(find(r, "browsed")).toMatchObject({ block: "buried", rule: "looked_not_bought", call: "hold" });
    expect(find(r, "browsed").reason).toMatch(/^Looked at, not bought: 2000 views in Ontario, 1\.0% added to cart/);
    expect(find(r, "riser")).toMatchObject({ call: "push", rule: "rising" });
    expect(find(r, "carted").rules).toContain("carted_not_bought");
    expect(find(r, "carted").block).toBe("ranked");
  });

  it("does nothing for a rule that is off, but still shows the signal", () => {
    const r = rank({ rules: { ...DEFAULT_RULES, looked_not_bought: false, under_seen: false } });
    expect(find(r, "browsed").block).toBe("ranked");
    expect(find(r, "browsed").rule).not.toBe("looked_not_bought");
    expect(find(r, "browsed").signals).toContain("looked_not_bought");
    expect(find(r, "gem").rule).toBeNull();
    expect(find(r, "gem").call).not.toBe("push");
  });

  it("lets a fresh sale and a merchandiser's own call beat the rules", () => {
    const fresh = rank({}, [], [...SALES, sale("browsed", "CA-ON", 1)]);
    expect(find(fresh, "browsed")).toMatchObject({ block: "just_sold", rule: "just_sold" });
    const pinned = rank({}, [{ id: "o1", productId: "p-browsed", color: "", regionCode: null, action: "pin", createdAt: hoursAgo(5) }]);
    expect(find(pinned, "browsed")).toMatchObject({ block: "pinned", position: 1, rules: [] });
  });

  it("turns the stock guard off when asked", () => {
    const broken = [item("thin", { sizesOnline: 1 })];
    const run = (rules = DEFAULT_RULES) =>
      rankRegion({ items: broken, sales: [], overrides: [], regions: REGIONS, region: ON, policy: { ...DEFAULT_MERCH_POLICY, rules }, now: NOW }).items[0]!;
    expect(run()).toMatchObject({ block: "pulled", rule: "stock_guard" });
    expect(run({ ...DEFAULT_RULES, stock_guard: false })).toMatchObject({ block: "ranked", rule: null });
  });

  it("keeps the stock promise: a key size out or under three weeks of cover holds a style back, and a front door is flagged to refill first", () => {
    const items = [
      item("key-out", { keySizesOut: ["M"] }),
      item("low-cover", { unitsTotal: 25, weeklyUnits: 10 }),
      item("door-out", { productId: "p-door-out", keySizesOut: ["L", "XL"] }),
      ...plain.map((k) => item(k)),
    ];
    const frontDoors = { lifts: new Map([["p-door-out", 1.4]]), returningShare: new Map([["CA-ON", 0.3]]) };
    const run = (policy: Partial<MerchPolicy> = {}) =>
      rankRegion({ items, sales: [...SALES, sale("key-out", "CA-ON", 2)], overrides: [], regions: REGIONS, region: ON, policy: { ...DEFAULT_MERCH_POLICY, ...policy }, now: NOW, frontDoors });
    const r = run();
    // A fresh sale would put it at the top, but not with a key size missing.
    expect(find(r, "key-out")).toMatchObject({ block: "pulled", rule: "stock_guard", reason: "Held back: key size M out online" });
    expect(find(r, "key-out").flags).toContain("Sold in Ontario 2 h ago, held back: key size M out online");
    expect(find(r, "low-cover").reason).toBe("Held back: 2 weeks of cover left");
    expect(find(r, "door-out").reason).toMatch(/^Held back: key sizes L, XL out online\. Its first-time buyers come back more than most, so refill it first$/);
    expect(find(r, "door-out").flags).toContain("First buyers come back: refill it first");
    expect(find(run({ promiseCoverWeeks: 0 }), "low-cover").block).not.toBe("pulled");
  });

  it("pushes a front door only when switched on, in a region winning new customers, with its sizes in stock", () => {
    const items = [item("door"), item("door-thin", { productId: "p-door-thin", sizesOnline: 3 }), ...plain.map((k) => item(k))];
    const frontDoors = { lifts: new Map([["p-door", 1.41], ["p-door-thin", 1.5]]), returningShare: new Map([["CA-ON", 0.3], ["US-NY", 0.7]]) };
    const run = (rules = DEFAULT_RULES, region = ON) =>
      rankRegion({ items, sales: SALES, overrides: [], regions: REGIONS, region, policy: { ...DEFAULT_MERCH_POLICY, rules }, now: NOW, frontDoors });
    const on = { ...DEFAULT_RULES, front_door: true };
    expect(DEFAULT_RULES.front_door).toBe(false);
    expect(find(run(), "door").rule).not.toBe("front_door");
    const door = find(run(on), "door");
    expect(door).toMatchObject({ call: "push", rule: "front_door" });
    expect(door.reason).toMatch(/^First buyers come back: they return 1\.41× as often/);
    expect(door.position).toBeLessThan(find(run(), "door").position);
    // Not where most orders already come from returning customers, and not with sizes missing.
    expect(find(run(on, REGIONS.find((r) => r.code === "US-NY")!), "door").rule).not.toBe("front_door");
    expect(find(run(on), "door-thin").rule).not.toBe("front_door");
  });
});

describe("regions", () => {
  it("adds stores' provinces, then the places that sell most, then the biggest markets, up to 23", () => {
    const existing = regionsFromCodes(["CA-ON"]);
    const add = regionsToAdd({ existing, storeCodes: ["CA-ON", "US-NY"], bySales: ["US-AZ", "CA-ON", "US-NY", "US-FL"] });
    expect(REGION_TARGET).toBe(23);
    expect(existing.length + add.length).toBe(23);
    // Kept, not added twice; stores first, then sales, then size.
    expect(add.slice(0, 4)).toEqual(["US-NY", "US-AZ", "US-FL", "US-CA"]);
    expect(new Set(add).size).toBe(add.length);
    expect(add).not.toContain("CA-ON");
    // Only countries the brand sells in.
    expect(largestMarkets(["CA"]).every((c) => c.startsWith("CA-"))).toBe(true);
    // Stores always get a region, even past 23.
    const full = regionsFromCodes(largestMarkets(["US"]).slice(0, 23));
    expect(regionsToAdd({ existing: full, storeCodes: ["CA-QC"], bySales: ["CA-BC"] })).toEqual(["CA-QC"]);
  });
});
