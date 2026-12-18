import { describe, expect, it } from "vitest";
import { ago, decay, overrideFor, railFrom, rankRegion } from "../src/lib/merch/rank";
import { regionCode, regionFor, regionName, regionsFromCodes } from "../src/lib/merch/regions";
import { railPayload, shopperRegion } from "../src/lib/merch/storefront";
import { DEFAULT_MERCH_POLICY, type MerchItem, type MerchOverride, type MerchPolicy, type SaleBucket } from "../src/lib/merch/types";

const NOW = new Date("2026-12-18T15:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const REGIONS = regionsFromCodes(["CA-ON", "CA-QC", "US-NY", "US"]);
const ON = REGIONS.find((r) => r.code === "CA-ON")!;
const QC = REGIONS.find((r) => r.code === "CA-QC")!;

function item(key: string, extra: Partial<MerchItem> = {}): MerchItem {
  return {
    key,
    productId: extra.productId ?? `p-${key}`,
    color: "Navy",
    title: `Style ${key}`,
    handle: `style-${key}`,
    category: "Tees",
    imageUrl: null,
    price: 58,
    variantGid: null,
    launchedAt: new Date("2026-03-01T00:00:00Z"),
    taggedNew: false,
    sizesTotal: 5,
    sizesOnline: 5,
    unitsOnline: 40,
    unitsTotal: 80,
    weeklyUnits: 10,
    ...extra,
  };
}
const sale = (key: string, regionCode: string | null, h: number, units = 1): SaleBucket => ({ key, regionCode, lastAt: hoursAgo(h), units });
const rank = (items: MerchItem[], sales: SaleBucket[], region = ON as typeof ON | null, overrides: MerchOverride[] = [], policy: Partial<MerchPolicy> = {}) =>
  rankRegion({ items, sales, overrides, regions: REGIONS, region, policy: { ...DEFAULT_MERCH_POLICY, ...policy }, now: NOW });
const order = (r: ReturnType<typeof rank>) => r.items.map((i) => i.item.key);

describe("regions", () => {
  it("builds codes from a country and a province", () => {
    expect(regionCode("ca", "on")).toBe("CA-ON");
    expect(regionCode("CA", "CA-ON")).toBe("CA-ON");
    expect(regionCode("US", null)).toBe("US");
    expect(regionCode(null, "ON")).toBeNull();
    expect(regionName("CA-QC")).toBe("Quebec");
    expect(regionName("US-NY")).toBe("New York");
  });
  it("matches a province first and falls back to the country", () => {
    expect(regionFor("CA-ON", REGIONS)?.code).toBe("CA-ON");
    expect(regionFor("US-TX", REGIONS)?.code).toBe("US");
    expect(regionFor("CA-AB", REGIONS)).toBeNull();
    expect(regionFor(null, REGIONS)).toBeNull();
  });
});

describe("ranking", () => {
  it("halves a sale's weight every half-life", () => {
    expect(decay(0, 48)).toBe(1);
    expect(decay(48, 48)).toBeCloseTo(0.5);
    expect(decay(96, 48)).toBeCloseTo(0.25);
    expect(ago(hoursAgo(0.2), NOW)).toBe("12 min ago");
    expect(ago(hoursAgo(5), NOW)).toBe("5 h ago");
  });

  it("puts a style at the top of a region the moment it sells there, and only there", () => {
    const items = ["a", "b", "c", "d"].map((k) => item(k));
    // "a" is the national best seller; "d" just sold one unit in Ontario.
    const sales = [sale("a", "US-NY", 30, 20), sale("b", "CA-QC", 40, 8), sale("d", "CA-ON", 0.1)];
    const ontario = rank(items, sales, ON);
    expect(ontario.items[0]!.item.key).toBe("d");
    expect(ontario.items[0]!.block).toBe("just_sold");
    expect(ontario.items[0]!.badge).toBe("Just sold in Ontario");
    expect(ontario.items[0]!.reason).toBe("Sold in Ontario 6 min ago");

    const quebec = rank(items, sales, QC);
    expect(quebec.items[0]!.item.key).toBe("b");
    expect(quebec.items.find((i) => i.item.key === "d")!.block).toBe("ranked");
  });

  it("gives the latest sales a few top places, newest first", () => {
    const items = ["a", "b", "c", "d", "e", "f"].map((k) => item(k));
    const sales = ["a", "b", "c", "d", "e"].map((k, i) => sale(k, "CA-ON", i + 1));
    const r = rank(items, sales, ON, [], { justSoldSlots: 3 });
    expect(order(r).slice(0, 3)).toEqual(["a", "b", "c"]);
    expect(r.items.slice(0, 3).every((i) => i.block === "just_sold")).toBe(true);
    expect(r.items[3]!.block).toBe("ranked");
  });

  it("lets a sale older than the window rank on heat alone", () => {
    const items = ["a", "b"].map((k) => item(k));
    const r = rank(items, [sale("a", "CA-ON", 30, 1), sale("b", "CA-ON", 40, 6)], ON);
    expect(order(r)).toEqual(["b", "a"]);
    expect(r.items.every((i) => i.block === "ranked")).toBe(true);
  });

  it("holds back styles shoppers can't buy, even when they just sold", () => {
    const items = [item("a", { sizesOnline: 2 }), item("b", { unitsOnline: 3 }), item("c")];
    const r = rank(items, [sale("a", "CA-ON", 0.5), sale("b", "CA-ON", 0.6)], ON);
    expect(order(r)).toEqual(["c", "a", "b"]);
    expect(r.items[1]!.call).toBe("pull");
    expect(r.items[1]!.reason).toBe("Held back: only 2 of 5 sizes online");
    expect(r.items[1]!.flags[0]).toMatch(/^Sold in Ontario 30 min ago, held back/);
    expect(r.items[2]!.reason).toBe("Held back: 3 units online");
    expect(railFrom(r, 12).map((i) => i.item.key)).toEqual(["c"]);
  });

  it("applies pins, pushes, burials and hides, the most specific first", () => {
    const items = ["a", "b", "c", "d", "e"].map((k) => item(k));
    const at = (m: number) => new Date(NOW.getTime() - m * 60_000);
    const overrides: MerchOverride[] = [
      { id: "1", productId: "p-e", color: "", regionCode: null, action: "pin", createdAt: at(10) },
      { id: "2", productId: "p-a", color: "", regionCode: null, action: "hide", createdAt: at(9) },
      { id: "3", productId: "p-a", color: "Navy", regionCode: "CA-ON", action: "bury", createdAt: at(8) },
      { id: "4", productId: "p-d", color: "", regionCode: "CA-ON", action: "push", createdAt: at(7) },
    ];
    const sales = [sale("a", "CA-ON", 0.2, 3), sale("b", "CA-ON", 30, 5), sale("c", "CA-ON", 40, 2)];
    const r = rank(items, sales, ON, overrides);
    // Pin first; "a" sold minutes ago but is buried in Ontario (beats the global hide); "d" is pushed above b and c.
    expect(order(r)).toEqual(["e", "d", "b", "c", "a"]);
    expect(r.items[0]!.reason).toBe("Pinned by hand everywhere");
    expect(r.items[1]!.call).toBe("push");
    expect(r.items[4]!.block).toBe("buried");

    const quebec = rank(items, sales, QC, overrides);
    const a = quebec.items.find((i) => i.item.key === "a")!;
    expect(a.block).toBe("hidden");
    expect(a.position).toBe(0);
    expect(railFrom(quebec, 12).some((i) => i.item.key === "a")).toBe(false);
    expect(overrideFor(items[3]!, overrides, QC)).toBeNull();
  });

  it("gives every sixth place to a style that needs clearing", () => {
    const hot = Array.from({ length: 8 }, (_, i) => item(`h${i}`));
    const slow = [item("s1", { weeklyUnits: 1, unitsTotal: 60 }), item("s2", { weeklyUnits: 0, unitsTotal: 30 })];
    const sales = hot.map((h, i) => sale(h.key, "CA-ON", 30 + i, 10 - i));
    const r = rank([...hot, ...slow], sales, ON);
    const keys = order(r);
    expect(keys[5]).toBe("s2"); // nothing sold in four weeks: the most to clear
    expect(keys.slice(6, 9)).toEqual(["h5", "h6", "h7"]); // the remaining hot styles fill in
    expect(keys.indexOf("s1")).toBe(9); // no more hot styles, so it follows them
    expect(r.items.find((i) => i.item.key === "s1")!.reason).toBe("Needs clearing: 60 weeks of cover, more than 16");
    const off = order(rank([...hot, ...slow], sales, ON, [], { clearEvery: 0 }));
    expect(off.slice(-2).sort()).toEqual(["s1", "s2"]);
  });

  it("calls the hottest fifth Push and badges them", () => {
    const items = Array.from({ length: 10 }, (_, i) => item(`i${i}`));
    const sales = items.map((it, i) => sale(it.key, "CA-ON", 30, 10 - i));
    const r = rank(items, sales, ON);
    expect(r.items.filter((i) => i.call === "push").map((i) => i.item.key)).toEqual(["i0", "i1"]);
    expect(r.items[0]!.badge).toBe("Trending in Ontario");
    expect(r.items[0]!.reason).toBe("Hot: 10 sold in Ontario in 7 days, 10 everywhere");
    expect(rank(items, sales, ON, [], { showBadges: false }).items[0]!.badge).toBeNull();
  });

  it("lifts new styles a little and never asks to clear them", () => {
    const items = [item("old", { weeklyUnits: 0, unitsTotal: 50 }), item("new", { launchedAt: new Date(NOW.getTime() - 3 * 86_400_000), weeklyUnits: 0, unitsTotal: 50 })];
    const r = rank(items, [], ON, [], { clearEvery: 0 });
    expect(order(r)).toEqual(["new", "old"]);
    expect(r.items[0]!.call).toBe("hold");
    expect(r.items[0]!.badge).toBe("New");
    expect(r.items[0]!.reason).toBe("New: launched 3 days ago");
    expect(r.items[1]!.call).toBe("clear");
  });

  it("ranks everywhere on every sale, including online orders with no region", () => {
    const items = ["a", "b"].map((k) => item(k));
    const r = rank(items, [sale("a", null, 0.3), sale("b", "CA-ON", 1)], null);
    expect(order(r)).toEqual(["a", "b"]);
    expect(r.items[0]!.badge).toBe("Just sold");
    expect(r.items[0]!.reason).toBe("Sold 18 min ago");
  });

  it("shows one card per style on the storefront", () => {
    const items = [item("a-navy", { productId: "p1" }), item("a-black", { productId: "p1", color: "Black" }), item("b", { productId: "p2" })];
    const r = rank(items, [sale("a-black", "CA-ON", 0.1), sale("a-navy", "CA-ON", 0.2)], ON);
    expect(railFrom(r, 12).map((i) => i.item.key)).toEqual(["a-black", "b"]);
    expect(railFrom(r, 1)).toHaveLength(1);
  });
});

describe("storefront", () => {
  it("finds the shopper's region from a preview, the host's geo headers, then the market country", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    const p = (q: string) => new URLSearchParams(q);
    expect(shopperRegion(h({ "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "NY" }), p("region=ca-qc"))).toBe("CA-QC");
    expect(shopperRegion(h({ "x-vercel-ip-country": "CA", "x-vercel-ip-country-region": "ON" }), p("country=US"))).toBe("CA-ON");
    expect(shopperRegion(h({ "cf-ipcountry": "CA", "cf-region-code": "BC" }), p(""))).toBe("CA-BC");
    expect(shopperRegion(h({ "cf-ipcountry": "XX" }), p("country=US"))).toBe("US");
    expect(shopperRegion(h({}), p("region=<script>"))).toBeNull();
  });

  it("sends the storefront handles and badges only", () => {
    const items = [item("a", { handle: "crew-tee", variantGid: "gid://shopify/ProductVariant/42" }), item("b", { handle: null })];
    const r = rank(items, [sale("a", "CA-ON", 0.1)], ON);
    const body = railPayload(r, railFrom(r, 12));
    expect(body.items).toEqual([
      { position: 1, handle: "crew-tee", title: "Style a", color: "Navy", variantId: "42", price: 58, imageUrl: null, badge: "Just sold in Ontario" },
    ]);
  });
});
