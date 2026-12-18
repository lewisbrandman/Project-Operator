import { describe, expect, it } from "vitest";
import { cleanColour, cleanSize, cleanTitle, curate, styleCode } from "../scripts/catalog";

const product = (over: Partial<Parameters<typeof curate>[0][number]> = {}) => ({
  title: "MENS KIER LONG SLEEVE TEE - B6U014F200",
  handle: "kier-tee-white",
  product_type: "MENS T-SHIRTS",
  tags: [],
  created_at: "2026-11-01T10:00:00-05:00",
  options: [
    { name: "Color", values: ["100 WHITE"] },
    { name: "Size", values: ["4/S", "5/M"] },
  ],
  variants: [
    { option1: "100 WHITE", option2: "4/S", option3: null, price: "98.00", available: true },
    { option1: "100 WHITE", option2: "5/M", option3: null, price: "98.00", available: true },
  ],
  images: [{ src: "https://cdn.shopify.com/s/files/1/x/tee.webp" }],
  ...over,
});

describe("demo catalog from a public store feed", () => {
  it("cleans titles, codes, colours and sizes", () => {
    expect(cleanTitle("MEN’S KIER LONG SLEEVE TEE - B6U014F200")).toBe("Kier Long Sleeve Tee");
    expect(cleanTitle("MENS ANTI-HERO POLO")).toBe("Anti-Hero Polo");
    expect(styleCode("MENS KIER TEE - b6u014f200")).toBe("B6U014F200");
    expect(styleCode("MENS CLASSIC POLO - NAVY")).toBeNull();
    expect(cleanColour("423 BARITONE BLUE")).toBe("Baritone Blue");
    expect(cleanSize("5/M")).toBe("M");
  });

  it("keeps men's full-price styles with a photo, at most two colourways a style", () => {
    const items = curate([
      product(),
      product({ handle: "kier-tee-black" }),
      product({ handle: "kier-tee-navy" }),
      product({ handle: "sale", tags: ["product_status:Markdowns"] }),
      product({ handle: "womens", product_type: "WOMENS T-SHIRTS" }),
      product({ handle: "no-photo", images: [] }),
    ]);
    expect(items.map((i) => i.handle)).toEqual(["kier-tee-white", "kier-tee-black"]);
    expect(items[0]).toMatchObject({ title: "Kier Long Sleeve Tee", category: "Tees", colour: "White", sizes: ["S", "M"], price: 98 });
  });
});
