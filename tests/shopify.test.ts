import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, hashPassword, safeEqual, verifyPassword } from "@/lib/crypto";
import { normalizeShopDomain } from "@/lib/shopify/config";
import {
  classifyChannel,
  classifyLocation,
  gidType,
  mapFlatMedia,
  mapInventoryLevel,
  mapOrder,
  mapOrderLine,
  mapOrderWebhook,
  mapProduct,
  mapVariant,
  parseSeason,
  splitOptions,
} from "@/lib/shopify/mappers";
import { fileName, flatImage, hubImage, isFlatImage } from "@/lib/product-images";
import { verifyCallbackHmac } from "@/lib/shopify/oauth";
import { verifyWebhookHmac } from "@/lib/shopify/webhooks";

const SECRET = "test-secret";

describe("OAuth callback hmac", () => {
  it("accepts Shopify's signature over the sorted parameters and rejects tampering", () => {
    const params = new URLSearchParams({ code: "abc", shop: "brand.myshopify.com", state: "s1", timestamp: "1700000000" });
    const message = "code=abc&shop=brand.myshopify.com&state=s1&timestamp=1700000000";
    params.set("hmac", createHmac("sha256", SECRET).update(message).digest("hex"));
    expect(verifyCallbackHmac(params, SECRET)).toBe(true);
    params.set("shop", "evil.myshopify.com");
    expect(verifyCallbackHmac(params, SECRET)).toBe(false);
    expect(verifyCallbackHmac(new URLSearchParams({ shop: "x" }), SECRET)).toBe(false);
  });
});

describe("webhook hmac", () => {
  it("checks the base64 signature of the raw body", () => {
    const body = JSON.stringify({ id: 1 });
    const header = createHmac("sha256", SECRET).update(body).digest("base64");
    expect(verifyWebhookHmac(body, header, SECRET)).toBe(true);
    expect(verifyWebhookHmac(body + " ", header, SECRET)).toBe(false);
    expect(verifyWebhookHmac(body, null, SECRET)).toBe(false);
  });
});

describe("crypto", () => {
  it("round-trips encrypted secrets and rejects a wrong key", () => {
    const key = Buffer.alloc(32, 7);
    const sealed = encryptSecret("shpat_token", key);
    expect(sealed).not.toContain("shpat_token");
    expect(decryptSecret(sealed, key)).toBe("shpat_token");
    expect(() => decryptSecret(sealed, Buffer.alloc(32, 8))).toThrow();
  });

  it("hashes and verifies passwords", async () => {
    const hash = await hashPassword("correct horse");
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
    expect(safeEqual("a", "ab")).toBe(false);
  });
});

describe("shop domains", () => {
  it("normalises what people type", () => {
    expect(normalizeShopDomain("Brand")).toBe("brand.myshopify.com");
    expect(normalizeShopDomain("https://brand.myshopify.com/admin")).toBe("brand.myshopify.com");
    expect(normalizeShopDomain("brand.com")).toBeNull();
    expect(normalizeShopDomain("bad domain")).toBeNull();
  });
});

describe("mappers", () => {
  it("reads gid types and seasons", () => {
    expect(gidType("gid://shopify/ProductVariant/1")).toBe("ProductVariant");
    expect(gidType(42)).toBeNull();
    expect(parseSeason(["new", "FW26"])).toBe("FW26");
    expect(parseSeason(["SS 2027"])).toBe("SS27");
    expect(parseSeason(["Spring 2026"])).toBe("Spring 2026");
    expect(parseSeason(["sale"])).toBeNull();
  });

  it("splits colour and size options", () => {
    expect(splitOptions([{ name: "Color", value: "Navy" }, { name: "Size", value: "M" }])).toEqual({ color: "Navy", size: "M" });
    expect(splitOptions([{ name: "Colour", value: "Sand" }])).toEqual({ color: "Sand", size: "One size" });
  });

  it("maps products and variants from bulk lines", () => {
    const product = mapProduct({ id: "gid://shopify/Product/1", title: "Tee", productType: "Tees", tags: ["FW26"], status: "ACTIVE" });
    expect(product).toMatchObject({ category: "Tees", season: "FW26", tags: ["FW26"] });
    const variant = mapVariant({
      id: "gid://shopify/ProductVariant/2",
      __parentId: "gid://shopify/Product/1",
      sku: "T-1",
      price: "58.00",
      selectedOptions: [{ name: "Size", value: "L" }],
      inventoryItem: { id: "gid://shopify/InventoryItem/3", unitCost: { amount: "18.5" } },
    });
    expect(variant).toMatchObject({ product_shopify_id: "gid://shopify/Product/1", size: "L", price: 58, unit_cost: 18.5 });
  });

  it("maps inventory quantities by name", () => {
    const level = mapInventoryLevel({
      id: "gid://shopify/InventoryLevel/9",
      __parentId: "gid://shopify/InventoryItem/3",
      location: { id: "gid://shopify/Location/5" },
      quantities: [
        { name: "available", quantity: 4 },
        { name: "on_hand", quantity: 6 },
        { name: "incoming", quantity: 2 },
      ],
    });
    expect(level).toEqual({
      inventory_item_id: "gid://shopify/InventoryItem/3",
      location_shopify_id: "gid://shopify/Location/5",
      available: 4,
      on_hand: 6,
      committed: 0,
      incoming: 2,
    });
  });

  it("classifies order channels and pro-rates refunded lines", () => {
    expect(classifyChannel({ sourceName: "pos", retailLocation: { id: "gid://shopify/Location/1" } })).toBe("pos");
    expect(classifyChannel({ sourceName: "web" })).toBe("online");
    expect(classifyChannel({ sourceName: "web", purchasingEntity: { __typename: "PurchasingCompany" } })).toBe("wholesale");
    const line = mapOrderLine({ id: "gid://shopify/LineItem/1", __parentId: "gid://shopify/Order/1", quantity: 2, currentQuantity: 1, discountedTotalSet: { shopMoney: { amount: "100.00" } } });
    expect(line).toMatchObject({ quantity: 2, net_quantity: 1, net_amount: 50 });
  });

  it("guesses location kinds from names", () => {
    expect(classifyLocation({ name: "Laval Distribution Centre" })).toBe("warehouse");
    expect(classifyLocation({ name: "Online Store" })).toBe("online");
    expect(classifyLocation({ name: "Yorkdale" })).toBe("store");
  });
});

describe("orders/create webhook", () => {
  const body = {
    id: 820982911946154500,
    admin_graphql_api_id: "gid://shopify/Order/820982911946154500",
    name: "#1042",
    created_at: "2026-12-18T09:30:00-05:00",
    cancelled_at: null,
    source_name: "web",
    location_id: null,
    company: null,
    email: "shopper@example.com",
    shipping_address: { name: "A Shopper", address1: "1 Main St", province_code: "ON", country_code: "CA" },
    line_items: [
      { id: 1, admin_graphql_api_id: "gid://shopify/LineItem/1", variant_id: 42, quantity: 2, current_quantity: 2, price: "58.00", discount_allocations: [{ amount: "10.00" }] },
      { id: 2, variant_id: null, quantity: 1, price: "5.00", discount_allocations: [] },
    ],
  };

  it("maps an online order and keeps no personal data", () => {
    const { order, lines } = mapOrderWebhook(body, { shippingRegion: false });
    expect(order).toEqual({
      shopify_id: "gid://shopify/Order/820982911946154500",
      name: "#1042",
      channel: "online",
      location_shopify_id: null,
      created_at: "2026-12-18T09:30:00-05:00",
      cancelled_at: null,
      ship_region_code: null,
      customer_ref: null,
    });
    expect(JSON.stringify({ order, lines })).not.toMatch(/shopper|Main St/);
    expect(lines[0]).toEqual({
      shopify_id: "gid://shopify/LineItem/1",
      order_shopify_id: order.shopify_id,
      variant_shopify_id: "gid://shopify/ProductVariant/42",
      quantity: 2,
      net_quantity: 2,
      net_amount: 106,
    });
    expect(lines[1]!.variant_shopify_id).toBeNull();
  });

  it("keeps the customer's id and nothing else about them, and none for wholesale", () => {
    const withCustomer = { ...body, customer: { id: 7001, email: "shopper@example.com", first_name: "Ann", phone: "+15555550100" } };
    const { order } = mapOrderWebhook(withCustomer, { shippingRegion: false });
    expect(order.customer_ref).toBe("gid://shopify/Customer/7001");
    expect(JSON.stringify(order)).not.toMatch(/shopper|Ann|5555/);
    expect(mapOrderWebhook({ ...withCustomer, company: { id: 9 } }, { shippingRegion: false }).order.customer_ref).toBeNull();
    expect(mapOrder({ id: "gid://shopify/Order/2", createdAt: "2026-12-01T00:00:00Z", sourceName: "web", customer: { id: "gid://shopify/Customer/8" } }).customer_ref).toBe(
      "gid://shopify/Customer/8",
    );
  });

  it("reads the shipping province only when allowed", () => {
    expect(mapOrderWebhook(body, { shippingRegion: true }).order.ship_region_code).toBe("CA-ON");
  });

  it("classifies store and wholesale orders", () => {
    expect(mapOrderWebhook({ ...body, source_name: "pos", location_id: 655 }, { shippingRegion: false }).order).toMatchObject({
      channel: "pos",
      location_shopify_id: "gid://shopify/Location/655",
    });
    expect(mapOrderWebhook({ ...body, company: { id: 9 } }, { shippingRegion: false }).order.channel).toBe("wholesale");
  });

  it("reads product images and shipping regions from bulk rows", () => {
    expect(mapProduct({ id: "gid://shopify/Product/1", title: "Tee", featuredMedia: { preview: { image: { url: "https://cdn.shopify.com/a.jpg" } } } }).image_url).toBe(
      "https://cdn.shopify.com/a.jpg",
    );
    expect(mapOrder({ id: "gid://shopify/Order/1", createdAt: "2026-12-01T00:00:00Z", sourceName: "web", shippingAddress: { provinceCode: "QC", countryCodeV2: "CA" } }).ship_region_code).toBe("CA-QC");
  });
});

describe("flat product photos", () => {
  const cdn = "https://cdn.shopify.com/s/files/1/0/files/";
  const model = [`${cdn}MT0200706-WHITE_4.webp?v=1`, `${cdn}MT0200706-WHITE_1.webp?v=1`];
  it("finds the flat front among model shots", () => {
    const images = [...model, `${cdn}MT0200706-WHITE_F1.webp?v=1`, `${cdn}MT0200706-WHITE_F2.webp?v=1`].map((url) => ({ url }));
    expect(flatImage(images)).toBe(`${cdn}MT0200706-WHITE_F1.webp?v=1`);
    expect(isFlatImage({ url: `${cdn}MT0200484-ECRU_F1_1.webp?v=2` })).toBe(true);
    expect(isFlatImage({ url: `${cdn}MT0200484-ECRU_F2_1.webp` })).toBe(false);
    expect(isFlatImage({ url: `${cdn}LOOK_4_0372.webp` })).toBe(false);
  });
  it("reads other brands' names and alt text", () => {
    expect(isFlatImage({ url: `${cdn}tee-navy-flatlay.jpg` })).toBe(true);
    expect(isFlatImage({ url: `${cdn}tee_navy_ghost_front.jpg` })).toBe(true);
    expect(isFlatImage({ url: `${cdn}TEE-NAVY-PACKSHOT-01.png` })).toBe(true);
    expect(isFlatImage({ url: `${cdn}flattering-fit.jpg` })).toBe(false);
    expect(isFlatImage({ url: `${cdn}tee.jpg`, alt: "Navy tee, flat lay" })).toBe(true);
    expect(isFlatImage({ url: `${cdn}tee.jpg`, alt: "Model wearing the navy tee" })).toBe(false);
  });
  it("falls back to the featured photo, then the first", () => {
    const images = model.map((url) => ({ url }));
    expect(hubImage(images, model[1])).toBe(model[1]);
    expect(hubImage(images)).toBe(model[0]);
    expect(hubImage([])).toBeNull();
    expect(fileName(`${cdn}a%20b_F1.jpg?v=3`)).toBe("a b_F1.jpg");
  });
  it("keeps flat photo lines from the bulk file", () => {
    expect(
      mapFlatMedia({ id: "gid://shopify/MediaImage/9", __parentId: "gid://shopify/Product/1", image: { url: `${cdn}X_F1.jpg`, altText: null } }),
    ).toEqual({ product_shopify_id: "gid://shopify/Product/1", url: `${cdn}X_F1.jpg` });
    expect(mapFlatMedia({ id: "gid://shopify/MediaImage/9", __parentId: "gid://shopify/Product/1", image: { url: model[0] } })).toBeNull();
    expect(mapFlatMedia({ id: "gid://shopify/Video/3", __parentId: "gid://shopify/Product/1" })).toBeNull();
  });
});
