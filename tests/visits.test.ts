import { describe, expect, it } from "vitest";
import { armFor, landingFor, personalise, shopperKey, sourceFor, twoProportionP } from "../src/lib/marketing/visits";
import type { RankedItem } from "../src/lib/merch/types";

const card = (productId: string, category: string, badge: string | null = null) =>
  ({ item: { productId, category, key: `${productId}|`, title: productId }, badge }) as unknown as RankedItem;

describe("anonymous shoppers", () => {
  it("hashes the browser id with the brand's salt and keeps one shopper in ten on the region's order", () => {
    const a = shopperKey("salt-a", "client-123456");
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toContain("client");
    expect(shopperKey("salt-b", "client-123456")).not.toBe(a);
    expect(shopperKey("salt-a", "client-123456")).toBe(a);
    const keys = Array.from({ length: 5000 }, (_, i) => shopperKey("s", `client-${i}`));
    const held = keys.filter((k) => armFor(k) === "holdout").length / keys.length;
    expect(held).toBeGreaterThan(0.085);
    expect(held).toBeLessThan(0.115);
  });

  it("reads where a visit starts and what sent it, coarsely", () => {
    expect(landingFor("/")).toBe("home");
    expect(landingFor("/en-ca")).toBe("home");
    expect(landingFor("/collections/Polos")).toBe("collection:polos");
    expect(landingFor("/fr-ca/collections/polos?page=2")).toBe("collection:polos");
    expect(landingFor("/collections/polos/products/classic-pique-polo")).toBe("product");
    expect(landingFor("/products/classic-pique-polo")).toBe("product");
    expect(landingFor("/search")).toBe("search");
    expect(landingFor("/pages/about")).toBe("other");
    expect(sourceFor("www.google.com")).toBe("search");
    expect(sourceFor("l.instagram.com")).toBe("social");
    expect(sourceFor("m.facebook.com")).toBe("social");
    expect(sourceFor("click.klaviyomail.com")).toBe("email");
    expect(sourceFor("")).toBe("direct");
    expect(sourceFor("blog.example.org")).toBe("other");
  });

  it("orders the rail for a shopper: what goes with what they viewed, their categories, and nothing they just bought", () => {
    const cards = [
      card("a", "Tees", "Just sold in Ontario"),
      card("b", "Polos"),
      card("c", "Shorts"),
      card("d", "Polos"),
      card("e", "Pants"),
      ...["f", "g", "h", "i", "j"].map((id) => card(id, "Shorts")),
    ];
    const pairs = new Map([["v1", new Map([["e", 4]])]]);
    const out = personalise(cards, { viewed: ["v1", "d"], bought: new Set(["a"]), categories: ["Polos"] }, pairs);
    // a was just bought, so it goes; e goes with v1 and rises to the top; the Polos (b, and d which they viewed) follow.
    expect(out.map((c) => c.item.productId).slice(0, 4)).toEqual(["e", "b", "d", "c"]);
    expect(out).toHaveLength(9);
    expect(out[0]!.badge).toBe("Goes with what you viewed");
    // A shopper with no history sees the region's order unchanged.
    expect(personalise(cards, { viewed: [], bought: new Set(), categories: [] }, pairs)).toBe(cards);
  });

  it("says how likely a gap between two buying rates is by chance", () => {
    expect(twoProportionP(330, 10000, 280, 10000)!).toBeLessThan(0.05);
    expect(twoProportionP(33, 1000, 28, 1000)!).toBeGreaterThan(0.3);
    expect(twoProportionP(1, 0, 1, 10)).toBeNull();
  });
});
