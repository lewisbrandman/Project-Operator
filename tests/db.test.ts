import { existsSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * End-to-end against a real Postgres: Shopify bulk lines are ingested, a
 * replenishment run is planned from them, a person edits and approves it,
 * and the action writer turns it into transfers exactly once.
 *
 * Needs TEST_DATABASE_URL (in .env.local or the environment). The database is wiped.
 */
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("database flow", () => {
  let db: typeof import("@/lib/db");
  let brandId: string;
  let userId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query("drop schema public cascade; create schema public;");
    await admin.end();
    process.env.DATABASE_URL = url;
    const { migrate } = await import("../scripts/migrate");
    await migrate(url, () => {});
    db = await import("@/lib/db");
    brandId = (await db.queryOne<{ id: string }>(`insert into brands (name) values ('Test brand') returning id`))!.id;
    userId = (await db.queryOne<{ id: string }>(
      `insert into users (email, name, password_hash) values ('t@test.dev', 'Tester', 'x') returning id`,
    ))!.id;
    for (const [key, name, kind, gid] of [
      ["wh", "Warehouse", "warehouse", "gid://shopify/Location/1"],
      ["s1", "Flagship", "store", "gid://shopify/Location/2"],
      ["s2", "Mall", "store", "gid://shopify/Location/3"],
    ] as const) {
      ids[key] = (await db.queryOne<{ id: string }>(
        `insert into locations (brand_id, shopify_id, name, kind) values ($1, $2, $3, $4) returning id`,
        [brandId, gid, name, kind],
      ))!.id;
    }
  });

  afterAll(async () => {
    await db?.closePool();
  });

  async function* lines(items: Record<string, unknown>[]) {
    for (const item of items) yield item;
  }

  it("ingests products, stock and orders from bulk lines", async () => {
    const { ingestInventory, ingestOrders, ingestProducts } = await import("@/lib/shopify/ingest");
    const sizes = ["S", "M", "L"];
    const productLines = [
      {
        id: "gid://shopify/Product/10", title: "Crew Tee", productType: "Tees", tags: ["FW26"], status: "ACTIVE",
        featuredMedia: { preview: { image: { url: "https://cdn.shopify.com/files/TEE-NAVY_1.jpg" } } },
      },
      { id: "gid://shopify/MediaImage/50", __parentId: "gid://shopify/Product/10", image: { url: "https://cdn.shopify.com/files/TEE-NAVY_1.jpg" } },
      { id: "gid://shopify/MediaImage/51", __parentId: "gid://shopify/Product/10", image: { url: "https://cdn.shopify.com/files/TEE-NAVY_F1.jpg" } },
      ...sizes.map((size, i) => ({
        id: `gid://shopify/ProductVariant/${100 + i}`,
        __parentId: "gid://shopify/Product/10",
        sku: `TEE-${size}`,
        price: "50.00",
        selectedOptions: [
          { name: "Color", value: "Navy" },
          { name: "Size", value: size },
        ],
        inventoryItem: { id: `gid://shopify/InventoryItem/${200 + i}`, unitCost: { amount: "15" } },
      })),
    ];
    expect(await ingestProducts(brandId, lines(productLines))).toEqual({ products: 1, variants: 3 });
    // The hub keeps the photo of the product lying flat, not the featured model shot.
    expect((await db.queryOne<{ image_url: string }>(`select image_url from products where brand_id = $1 and shopify_id = 'gid://shopify/Product/10'`, [brandId]))!.image_url).toBe(
      "https://cdn.shopify.com/files/TEE-NAVY_F1.jpg",
    );

    const levelLines = sizes.flatMap((_, i) => [
      { id: `gid://shopify/InventoryItem/${200 + i}`, variant: { id: `gid://shopify/ProductVariant/${100 + i}` } },
      {
        id: `gid://shopify/InventoryLevel/${300 + i}`,
        __parentId: `gid://shopify/InventoryItem/${200 + i}`,
        location: { id: "gid://shopify/Location/1" },
        quantities: [{ name: "available", quantity: 50 }],
      },
      {
        id: `gid://shopify/InventoryLevel/${400 + i}`,
        __parentId: `gid://shopify/InventoryItem/${200 + i}`,
        location: { id: "gid://shopify/Location/2" },
        quantities: [{ name: "available", quantity: 1 }],
      },
      {
        id: `gid://shopify/InventoryLevel/${500 + i}`,
        __parentId: `gid://shopify/InventoryItem/${200 + i}`,
        location: { id: "gid://shopify/Location/999" }, // a location Operator hasn't synced
        quantities: [{ name: "available", quantity: 9 }],
      },
    ]);
    expect(await ingestInventory(brandId, lines(levelLines))).toEqual({ levels: 6, skipped: 3 });

    // Two units of each size a week at the flagship for the last eight full weeks.
    const monday = new Date();
    monday.setUTCHours(12, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const orderLines: Record<string, unknown>[] = [];
    for (let week = 1; week <= 8; week++) {
      const day = new Date(monday.getTime() - week * 7 * 86400000 + 2 * 86400000);
      const orderId = `gid://shopify/Order/${1000 + week}`;
      orderLines.push({ id: orderId, name: `#${week}`, createdAt: day.toISOString(), sourceName: "pos", retailLocation: { id: "gid://shopify/Location/2" } });
      sizes.forEach((_, i) =>
        orderLines.push({
          id: `gid://shopify/LineItem/${week * 10 + i}`,
          __parentId: orderId,
          quantity: 2,
          currentQuantity: 2,
          variant: { id: `gid://shopify/ProductVariant/${100 + i}` },
          discountedTotalSet: { shopMoney: { amount: "100.00" } },
        }),
      );
    }
    expect(await ingestOrders(brandId, lines(orderLines))).toEqual({ orders: 8, lines: 24 });
    const pos = await db.queryOne<{ n: number }>(`select count(*)::int as n from orders where channel = 'pos' and location_id = $1`, [ids.s1]);
    expect(pos!.n).toBe(8);

    // Re-ingesting is idempotent.
    await ingestOrders(brandId, lines(orderLines));
    expect((await db.queryOne<{ n: number }>(`select count(*)::int as n from order_lines`))!.n).toBe(24);
  });

  it("plans, edits and approves a replenishment run, writing each transfer once", async () => {
    const { approveRun, createReplenishmentRun, updateLine } = await import("@/lib/allocation/runs");
    const { runJobs } = await import("@/lib/jobs");
    const { jobHandlers } = await import("@/lib/handlers");

    const runId = await createReplenishmentRun(brandId, userId);
    const planned = await db.query<{ id: string; to_location_id: string; proposed_qty: number; reason: string }>(
      `select id, to_location_id, proposed_qty, reason from allocation_lines where run_id = $1 order by proposed_qty desc`,
      [runId],
    );
    // Only the flagship carries the tee; each size sells 2 a week with 1 on hand.
    expect(planned).toHaveLength(3);
    expect(planned.every((l) => l.to_location_id === ids.s1)).toBe(true);
    expect(planned[0]!.reason).toMatch(/^Sells 2\/wk/);

    await updateLine(brandId, userId, planned[2]!.id, { approvedQty: 0, editReason: "Store is refitting" });
    await updateLine(brandId, userId, planned[1]!.id, { approvedQty: 4, editReason: null });

    const result = await approveRun(brandId, userId, runId);
    expect(result).toEqual({ transfers: 1, lines: 2 });
    await expect(approveRun(brandId, userId, runId)).rejects.toThrow(/already decided/);

    const action = await db.queryOne<{ payload: { transfer: { originLocationId: string; destinationLocationId: string; lineItems: { quantity: number }[] } } }>(
      `select payload from actions where subject = $1`,
      [`allocation_run:${runId}`],
    );
    expect(action!.payload.transfer.originLocationId).toBe("gid://shopify/Location/1");
    expect(action!.payload.transfer.destinationLocationId).toBe("gid://shopify/Location/2");
    expect(action!.payload.transfer.lineItems.map((l) => l.quantity).sort()).toEqual([4, planned[0]!.proposed_qty].sort());

    // No Shopify store is connected, so the writer records the transfer without sending it.
    const ran = await runJobs(jobHandlers);
    expect(ran.filter((r) => r.kind === "action.execute")).toEqual([expect.objectContaining({ ok: true })]);
    const run = await db.queryOne<{ status: string }>(`select status from allocation_runs where id = $1`, [runId]);
    expect(run!.status).toBe("sent");
    const audit = await db.query<{ action: string }>(`select action from audit_log where subject = $1 order by id`, [`allocation_run:${runId}`]);
    expect(audit.map((a) => a.action)).toEqual([
      "allocation.replenishment.created",
      "allocation.line.edited",
      "allocation.line.edited",
      "allocation.run.approved",
      "shopify.transfer.create.skipped",
    ]);
  });

  it("moves a style to the top of its region the moment a sale arrives by webhook", async () => {
    const { ingestInventory, ingestOrderWebhook, ingestProducts } = await import("@/lib/shopify/ingest");
    const { ensureRegions, rankForBrand } = await import("@/lib/merch/load");
    await db.query(`update locations set country = 'CA', region = 'ON' where id = $1`, [ids.s1]);
    await db.query(`update locations set country = 'US', region = 'NY' where id = $1`, [ids.s2]);
    await db.query(`update products set handle = 'crew-tee' where brand_id = $1`, [brandId]);
    const sizes = ["S", "M", "L"];
    await ingestProducts(
      brandId,
      lines([
        { id: "gid://shopify/Product/20", title: "Pique Polo", handle: "pique-polo", productType: "Polos", status: "ACTIVE" },
        ...sizes.map((size, i) => ({
          id: `gid://shopify/ProductVariant/${600 + i}`,
          __parentId: "gid://shopify/Product/20",
          price: "90.00",
          selectedOptions: [{ name: "Color", value: "Black" }, { name: "Size", value: size }],
          inventoryItem: { id: `gid://shopify/InventoryItem/${700 + i}` },
        })),
      ]),
    );
    await ingestInventory(
      brandId,
      lines(
        sizes.map((_, i) => ({
          id: `gid://shopify/InventoryLevel/${800 + i}`,
          __parentId: `gid://shopify/InventoryItem/${700 + i}`,
          location: { id: "gid://shopify/Location/1" },
          quantities: [{ name: "available", quantity: 30 }],
        })),
      ),
    );
    const regions = await ensureRegions(brandId);
    // Both stores' provinces, then the biggest markets as shells: 23 regions, 24 choices with Everywhere.
    expect(regions).toHaveLength(23);
    expect(regions.map((r) => r.code)).toEqual(expect.arrayContaining(["US-NY", "CA-ON", "US-CA", "US-TX", "CA-QC"]));
    expect((await ensureRegions(brandId)).length).toBe(23);

    // A shopper buys the polo in the New York store.
    const written = await ingestOrderWebhook(
      brandId,
      {
        id: 5001,
        admin_graphql_api_id: "gid://shopify/Order/5001",
        name: "#5001",
        created_at: new Date().toISOString(),
        source_name: "pos",
        location_id: 3,
        line_items: [{ id: 9001, variant_id: 601, quantity: 1, price: "90.00", discount_allocations: [] }],
      },
      { shippingRegion: false },
    );
    expect(written).toMatchObject({ channel: "pos", lines: 1 });
    const order = await db.queryOne<{ region_code: string; location_id: string }>(`select region_code, location_id from orders where shopify_id = 'gid://shopify/Order/5001'`);
    expect(order).toEqual({ region_code: "US-NY", location_id: ids.s2 });

    const ny = (await rankForBrand(brandId, { regionCode: "US-NY" })).ranking;
    expect(ny.items[0]).toMatchObject({ block: "just_sold", badge: "Just sold in New York" });
    expect(ny.items[0]!.item.title).toBe("Pique Polo");
    const on = (await rankForBrand(brandId, { regionCode: "CA-ON" })).ranking;
    expect(on.items.find((i) => i.item.title === "Pique Polo")!.block).not.toBe("just_sold");

    // The storefront asks for New York's order and gets the polo first, with no sales figures.
    await db.query(`insert into shops (brand_id, shop_domain) values ($1, 'test-shop.myshopify.com')`, [brandId]);
    const { GET } = await import("@/app/api/storefront/rail/route");
    const { NextRequest } = await import("next/server");
    const res = await GET(new NextRequest("http://localhost/api/storefront/rail?shop=test-shop&count=4", { headers: { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "NY" } }));
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as { region: { code: string }; items: { handle: string; badge: string; variantId: string }[] };
    expect(body.region.code).toBe("US-NY");
    expect(body.items[0]).toMatchObject({ handle: "pique-polo", badge: "Just sold in New York" });
    expect(JSON.stringify(body)).not.toMatch(/units|reason|score/i);
    const missing = await GET(new NextRequest("http://localhost/api/storefront/rail?shop=nobody"));
    expect(missing.status).toBe(404);
  });

  it("counts the storefront pixel's events into the region's engagement, keeping nothing about the shopper", async () => {
    const { POST } = await import("@/app/api/storefront/events/route");
    const { NextRequest } = await import("next/server");
    const { rankForBrand } = await import("@/lib/merch/load");
    const post = (body: unknown) =>
      POST(
        new NextRequest("http://localhost/api/storefront/events", {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "text/plain", "x-vercel-ip-country": "CA", "x-vercel-ip-country-region": "ON" },
        }),
      );
    const batch = {
      shop: "test-shop.myshopify.com",
      events: [
        { t: "impression", v: "gid://shopify/ProductVariant/600" },
        { t: "view", v: "600" },
        { t: "view", v: "gid://shopify/ProductVariant/601" },
        { t: "add", v: "601", q: 2 },
        { t: "purchase", v: "601", q: 1 },
        { t: "view", v: "999999" }, // not ours: skipped
      ],
    };
    const res = await post(batch);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual({ counted: 5 });
    await post(batch);

    // Two batches in the same hour add up in one row: counts only, region from the request.
    const rows = await db.query(`select region_code, source, impressions, views, adds, purchases from engagement_buckets where brand_id = $1`, [brandId]);
    expect(rows).toEqual([{ region_code: "CA-ON", source: "pixel", impressions: 2, views: 4, adds: 4, purchases: 2 }]);
    const on = (await rankForBrand(brandId, { regionCode: "CA-ON" })).ranking;
    expect(on.items.find((i) => i.item.title === "Pique Polo")!.engagement).toMatchObject({ views: 4, adds: 4, purchases: 2, judged: false });

    expect((await post({ shop: "nobody.myshopify.com", events: [] })).status).toBe(404);
    expect((await post({ shop: "test-shop.myshopify.com", events: [{ t: "hover", v: "1" }] })).status).toBe(400);
  });

  it("follows a consenting shopper's visit under a salted hash, orders the rail for them, and forgets it after 30 days", async () => {
    const { POST } = await import("@/app/api/storefront/events/route");
    const { GET } = await import("@/app/api/storefront/rail/route");
    const { NextRequest } = await import("next/server");
    const { armFor, purgeOldVisits, recordVisit, shopperKey } = await import("@/lib/marketing/visits");
    const geo = { "x-vercel-ip-country": "CA", "x-vercel-ip-country-region": "ON" };
    const shop = "test-shop.myshopify.com";
    const post = (body: unknown) =>
      POST(new NextRequest("http://localhost/api/storefront/events", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "text/plain", ...geo } }));
    const { visitor_salt: salt } = (await db.queryOne<{ visitor_salt: string }>(`select visitor_salt from brands where id = $1`, [brandId]))!;
    const key = (sid: string) => shopperKey(salt, sid);

    // One browser on the ordered site and one held back on the region's order.
    const sids = Array.from({ length: 200 }, (_, i) => `browser-${i}-0000`);
    const ruled = sids.find((s) => armFor(key(s)) === "ruled")!;
    const held = sids.find((s) => armFor(key(s)) === "holdout")!;
    for (const sid of [ruled, held]) {
      await post({ shop, sid, events: [{ t: "page", p: "/collections/polos", r: "www.google.com" }, { t: "view", v: "600" }, { t: "add", v: "601" }] });
      await post({ shop, sid, events: [{ t: "purchase", v: "601", q: 1 }] });
    }

    // Two batches minutes apart make one visit; the browser id itself is never stored.
    const visits = await db.query<Record<string, unknown>>(
      `select shopper, arm, region_code, landing, source, return_visit, views, adds, purchased, revenue::float as revenue
         from shopper_visits where brand_id = $1 order by arm desc`,
      [brandId],
    );
    expect(visits).toEqual([
      { shopper: key(ruled), arm: "ruled", region_code: "CA-ON", landing: "collection:polos", source: "search", return_visit: false, views: 1, adds: 1, purchased: true, revenue: 90 },
      { shopper: key(held), arm: "holdout", region_code: "CA-ON", landing: "collection:polos", source: "search", return_visit: false, views: 1, adds: 1, purchased: true, revenue: 90 },
    ]);
    const stored = JSON.stringify([await db.query(`select * from shopper_visits`), await db.query(`select * from visit_events`)]);
    expect(stored).not.toContain("browser-");
    expect(await db.query(`select kind, qty from visit_events e join shopper_visits s on s.id = e.visit_id where s.shopper = $1 order by kind`, [key(ruled)])).toEqual([
      { kind: "add", qty: 1 },
      { kind: "purchase", qty: 1 },
      { kind: "view", qty: 1 },
    ]);

    // An hour later the same browser starts a new visit, marked as a return.
    const later = await recordVisit(brandId, "CA-ON", ruled, [{ t: "view", v: "600" }], { now: new Date(Date.now() + 3_600_000) });
    expect(later).toMatchObject({ arm: "ruled", events: 1 });
    expect((await db.queryOne<{ return_visit: boolean }>(`select return_visit from shopper_visits where id = $1`, [later!.visitId]))!.return_visit).toBe(true);

    // The polo they just bought drops out of the ordered shopper's rail; the held-back shopper sees the region's order.
    const rail = async (sid?: string) => {
      const res = await GET(new NextRequest(`http://localhost/api/storefront/rail?shop=test-shop&count=10${sid ? `&sid=${sid}` : ""}`, { headers: geo }));
      return ((await res.json()) as { items: { handle: string }[] }).items.map((i) => i.handle);
    };
    const everyone = await rail();
    expect(everyone).toContain("pique-polo");
    expect(await rail(ruled)).not.toContain("pique-polo");
    expect(await rail(held)).toEqual(everyone);
    expect(await rail("bad id!")).toEqual(everyone);

    // Visits older than 30 days are deleted with their events.
    await db.query(`update shopper_visits set last_at = now() - interval '31 days' where shopper = $1`, [key(held)]);
    expect(await purgeOldVisits()).toBe(1);
    expect(await db.query(`select 1 from visit_events e join shopper_visits s on s.id = e.visit_id where s.shopper = $1`, [key(held)])).toHaveLength(0);
    expect(await db.query(`select 1 from shopper_visits where brand_id = $1`, [brandId])).toHaveLength(2);
  });

  it("places, moves and receives a purchase order, keeping the supplier's record", async () => {
    const { advancePurchaseOrder, createPurchaseOrder, moveExpectedDate, purchaseOrders, supplierActivity, supplierList, upsertSupplier } =
      await import("@/lib/suppliers/queries");
    const supplierId = await upsertSupplier(brandId, userId, null, { name: "Test Mill", lead_time_days: 60 });
    const product = await db.queryOne<{ id: string }>(`select id from products where brand_id = $1 and title = 'Crew Tee'`, [brandId]);
    const po = await createPurchaseOrder(brandId, userId, {
      supplierId,
      productId: product!.id,
      color: "Navy",
      units: 90,
      unitCost: 12,
      expectedAt: "2027-03-01",
      status: "placed",
    });
    expect(po.number).toMatch(/^PO-\d{2}-0001$/);
    // The tee sold evenly across S, M and L, so the order splits evenly.
    const lines = await db.query<{ quantity: number }>(`select quantity from purchase_order_lines where po_id = $1`, [po.id]);
    expect(lines.map((l) => l.quantity)).toEqual([30, 30, 30]);
    expect((await db.queryOne<{ supplier_id: string }>(`select supplier_id from products where id = $1`, [product!.id]))!.supplier_id).toBe(supplierId);

    await moveExpectedDate(brandId, userId, po.id, "2027-03-15", "Fabric late");
    for (const expected of ["in_production", "shipped", "received"]) {
      expect(await advancePurchaseOrder(brandId, userId, po.id)).toBe(expected);
    }
    await expect(advancePurchaseOrder(brandId, userId, po.id)).rejects.toThrow(/received/);

    const [row] = await purchaseOrders(brandId, { supplierId });
    expect(row).toMatchObject({ status: "received", units: 90, receivedUnits: 90, value: 1080 });
    const [supplier] = await supplierList(brandId, { id: supplierId });
    expect(supplier).toMatchObject({ openPos: 0, receivedPos: 1, onTimePos: 1, styles: 1 });
    const activity = await supplierActivity(brandId, supplierId);
    expect(activity.map((a) => a.action)).toEqual(["po.received", "po.shipped", "po.in_production", "po.expected.moved", "po.placed", "supplier.created"]);
    expect(activity.find((a) => a.action === "po.expected.moved")!.details).toMatchObject({ from: "2027-03-01", to: "2027-03-15", reason: "Fabric late" });
  });

  it("scores customers from their orders, lists them with holdouts, and forgets one when Shopify asks", async () => {
    const { refreshCustomerValues } = await import("@/lib/marketing/customers");
    const { frontDoors, listCsv, listMembers, listSummaries, loadModel, segmentSummary } = await import("@/lib/marketing/queries");
    const { ingestOrderWebhook } = await import("@/lib/shopify/ingest");
    const variants = await db.query<{ id: string; price: string }>(`select id, price from variants where brand_id = $1 and price is not null order by shopify_id`, [brandId]);
    const DAY = 86_400_000;
    const now = Date.now();
    const orders: { id: string; ref: string; at: string; channel: string; region: string }[] = [];
    const orderLines: { order_id: string; variant_id: string; net: number }[] = [];
    const buy = (ref: string, daysAgo: number, channel = "online", v = 0) => {
      const id = crypto.randomUUID();
      orders.push({ id, ref, at: new Date(now - daysAgo * DAY).toISOString(), channel, region: "CA-ON" });
      const variant = variants[v % variants.length]!;
      orderLines.push({ order_id: id, variant_id: variant.id, net: Number(variant.price) });
    };
    const ref = (n: number) => `gid://shopify/Customer/${9_100_000 + n}`;
    // Regulars every month or so, one-time buyers long ago, and newcomers this week.
    for (let i = 0; i < 60; i++) for (let d = 170 - (i % 9); d > 0; d -= 28 + (i % 5)) buy(ref(i), d, i % 3 ? "online" : "pos", i);
    for (let i = 60; i < 100; i++) buy(ref(i), 190 + (i % 10), "online", i);
    for (let i = 100; i < 120; i++) buy(ref(i), 3 + (i % 4), "pos", i);
    // One order, at full price, about six weeks ago: due a second.
    for (let i = 120; i < 135; i++) buy(ref(i), 40 + (i % 3), "online", 0);
    await db.query(
      `insert into orders (id, brand_id, channel, created_at, region_code, customer_ref)
       select r.id, $1, r.channel, r.at, r.region, r.ref from jsonb_to_recordset($2::jsonb) as r(id uuid, ref text, at timestamptz, channel text, region text)`,
      [brandId, JSON.stringify(orders)],
    );
    await db.query(
      `insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount)
       select $1, r.order_id, r.variant_id, 1, 1, r.net from jsonb_to_recordset($2::jsonb) as r(order_id uuid, variant_id uuid, net numeric)`,
      [brandId, JSON.stringify(orderLines)],
    );

    const result = await refreshCustomerValues(brandId);
    expect(result).toMatchObject({ fitted: true });
    expect(result.customers).toBeGreaterThanOrEqual(120);
    const seg = async (n: number) => (await db.queryOne<{ segment: string }>(`select segment from customer_values where customer_ref = $1`, [ref(n)]))!.segment;
    expect(["active", "best"]).toContain(await seg(0));
    expect(await seg(105)).toBe("new");
    expect(["lapsed", "second_order_due"]).toContain(await seg(70));
    const regular = (await db.queryOne<{ value_52w: string; p_alive: string }>(`select value_52w, p_alive from customer_values where customer_ref = $1`, [ref(0)]))!;
    const oneTime = (await db.queryOne<{ value_52w: string; p_alive: string }>(`select value_52w, p_alive from customer_values where customer_ref = $1`, [ref(70)]))!;
    expect(Number(regular.value_52w)).toBeGreaterThan(Number(oneTime.value_52w));
    expect(Number(oneTime.p_alive)).toBeLessThan(1);

    const model = (await loadModel(brandId))!;
    expect(model.notes.secondOrder.n).toBeGreaterThanOrEqual(60);
    expect(model.notes.regions[0]).toMatchObject({ code: "CA-ON" });
    expect((await segmentSummary(brandId)).reduce((s, r) => s + r.customers, 0)).toBe(result.customers);
    const doors = await frontDoors(brandId);
    expect(doors.map((d) => d.title).sort()).toEqual(expect.arrayContaining(["Crew Tee", "Pique Polo"]));
    expect(doors.every((d) => d.call === "too_few")).toBe(true);
    // The audit: deciles share out every customer's sales, and new plus returning are everyone who bought.
    const { auditPeriods, auditSpan, newVsExisting, revenueByCohort, secondOrderCurve, valueByDecile } = await import("@/lib/marketing/audit");
    const span = await auditSpan(brandId);
    const periods = auditPeriods(new Date(), span.first)!;
    expect(periods.weeks).toBeGreaterThanOrEqual(13);
    const deciles = await valueByDecile(brandId, periods.current);
    expect(deciles.deciles.reduce((sum, d) => sum + d.share, 0)).toBeCloseTo(1, 6);
    expect(deciles.deciles[0]!.avgSpend).toBeGreaterThanOrEqual(deciles.deciles[deciles.deciles.length - 1]!.avgSpend);
    const split = await newVsExisting(brandId, periods);
    expect(split.current.new.customers + split.current.existing.customers).toBe(deciles.customers);
    expect(split.current.unidentified).toBeCloseTo(deciles.unidentified, 2);
    const curve = (await secondOrderCurve(brandId, new Date()))!;
    expect(curve.horizon).toBe(90);
    expect(curve.points[0]).toEqual({ day: 0, share: 0 });
    expect(curve.points[curve.points.length - 1]!.share).toBeCloseTo(curve.share, 6);
    const layers = (await revenueByCohort(brandId, new Date(), span.first))!;
    expect(layers.bands[layers.bands.length - 1]).toBe("No customer record");
    expect(layers.months.every((m) => m.values.length === layers.bands.length)).toBe(true);

    const lists = await listSummaries(brandId);
    for (const l of lists) expect(l.sending + l.held).toBe(l.total);
    const due = await listMembers(brandId, "second_order");
    expect(due.every((m) => m.ref.startsWith("gid://shopify/Customer/"))).toBe(true);
    expect(due.length).toBeGreaterThanOrEqual(15);
    const csv = listCsv("second_order", due).trim().split("\n");
    expect(csv[0]).toBe("shopify_customer_id,group,message,first_style,size,pick_1,pick_2,pick_3,discount,predicted_value_52w,chance_still_buying,same_person_other_ids");
    expect(csv.length).toBe(due.length + 1);
    // First message, their first style and size, picks from other families, and no discount since they paid full price.
    const row = csv.find((l) => l.startsWith("9100120,"))!.split(",");
    expect(row).toHaveLength(12);
    expect(row.slice(1, 3)).toEqual([row[1] === "hold_back" ? "hold_back" : "send", "1"]);
    expect(row[3]).toBeTruthy();
    expect(row[8]).toBe("none");
    const picks = row.slice(5, 8).filter(Boolean);
    expect(picks.length).toBeGreaterThan(0);
    const firstHandle = (await db.queryOne<{ handle: string }>(`select p.handle from products p where lower(btrim(p.title)) = lower($1) and p.brand_id = $2 limit 1`, [row[3], brandId]))?.handle;
    expect(picks).not.toContain(firstHandle);

    // Regulars who always paid full price are protected from discounts, but for a held-back tenth.
    const protectedOnes = await listMembers(brandId, "protect_full_price");
    expect(protectedOnes.length).toBeGreaterThanOrEqual(50);
    const protectCsv = listCsv("protect_full_price", protectedOnes).trim().split("\n");
    expect(protectCsv[0]).toBe("shopify_customer_id,group,orders,full_price_share,predicted_value_52w,chance_still_buying,same_person_other_ids");
    expect(protectCsv[1]).toMatch(/^91000\d\d,(protect|hold_back),\d+,1\.00,\d+\.\d\d,[01]\.\d{3},$/);

    // Shopify asks Operator to erase customer 0: the id leaves every order and score, and a later order can't bring it back.
    process.env.SHOPIFY_API_SECRET = "test-secret";
    (await import("@/lib/env")).resetEnvCache();
    const { createHmac } = await import("node:crypto");
    const { POST } = await import("@/app/api/webhooks/shopify/route");
    const { NextRequest } = await import("next/server");
    const hook = (topic: string, payload: unknown) => {
      const raw = JSON.stringify(payload);
      return POST(
        new NextRequest("http://localhost/api/webhooks/shopify", {
          method: "POST",
          body: raw,
          headers: { "x-shopify-topic": topic, "x-shopify-shop-domain": "test-shop.myshopify.com", "x-shopify-hmac-sha256": createHmac("sha256", "test-secret").update(raw).digest("base64") },
        }),
      );
    };
    const held = Number((await db.queryOne<{ n: string }>(`select count(*) as n from orders where customer_ref = $1`, [ref(0)]))!.n);
    expect((await hook("customers/data_request", { customer: { id: 9_100_000 } })).status).toBe(200);
    expect((await hook("customers/redact", { customer: { id: 9_100_000, email: "gone@example.com" }, orders_to_redact: [] })).status).toBe(200);
    expect(Number((await db.queryOne<{ n: string }>(`select count(*) as n from orders where customer_ref = $1`, [ref(0)]))!.n)).toBe(0);
    expect(await db.queryOne(`select 1 from customer_values where customer_ref = $1`, [ref(0)])).toBeUndefined();
    const privacy = await db.query<{ action: string; details: Record<string, unknown> }>(`select action, details from audit_log where action like 'privacy.customers%' order by id`);
    expect(privacy.map((p) => p.action)).toEqual(["privacy.customers/data_request", "privacy.customers/redact"]);
    expect(privacy[0]!.details).toMatchObject({ orders: held, scored: true });
    expect(privacy[1]!.details).toMatchObject({ orders: held });
    expect(JSON.stringify(privacy)).not.toMatch(/gone@example/);

    const later = (id: number, customer: number) =>
      ingestOrderWebhook(
        brandId,
        { id, name: `#${id}`, created_at: new Date().toISOString(), source_name: "web", customer: { id: customer }, line_items: [] },
        { shippingRegion: false },
      );
    await later(6001, 9_100_000);
    await later(6002, 9_100_001);
    const refs = await db.query<{ shopify_id: string; customer_ref: string | null }>(
      `select shopify_id, customer_ref from orders where shopify_id in ('gid://shopify/Order/6001', 'gid://shopify/Order/6002') order by shopify_id`,
    );
    expect(refs.map((r) => r.customer_ref)).toEqual([null, ref(1)]);
  });

  it("retries a failing job with backoff and gives up after its attempts", async () => {
    const { enqueueJob, runJobs } = await import("@/lib/jobs");
    const id = await enqueueJob("test.fail", {}, { maxAttempts: 2 });
    const boom = { "test.fail": async () => { throw new Error("boom"); } };
    await runJobs(boom);
    let job = await db.queryOne<{ status: string; attempts: number; last_error: string }>(`select status, attempts, last_error from jobs where id = $1`, [id]);
    expect(job).toMatchObject({ status: "queued", attempts: 1, last_error: "boom" });
    await db.query(`update jobs set run_at = now() where id = $1`, [id]);
    await runJobs(boom);
    job = await db.queryOne(`select status, attempts, last_error from jobs where id = $1`, [id]);
    expect(job).toMatchObject({ status: "failed", attempts: 2 });
  });
  it("measures every tab for the forecast and shares one set of saved assumptions", async () => {
    const { loadForecastInput, loadScenario, saveAssumptions } = await import("@/lib/scenarios/load");
    const { DRIVERS, runCases } = await import("@/lib/scenarios/model");
    const input = await loadForecastInput(brandId);
    expect(input.future).toHaveLength(input.horizonWeeks);
    expect(input.history).toHaveLength(26);
    for (const d of DRIVERS) expect(input.measured[d.id]).toBeDefined();
    const cases = runCases(input, (await loadScenario(brandId, db.pool() as never)).assumptions);
    for (const c of ["worst", "base", "best"] as const) {
      expect(Number.isFinite(cases[c].totals.sales)).toBe(true);
      expect(Number.isFinite(cases[c].totals.closingStock)).toBe(true);
    }

    // A value saved on one tab is what every tab reads; out of order values are put in order.
    await saveAssumptions(brandId, userId, [{ driver: "instock", worst: 0.95, base: 0.9, best: 0.7 }], []);
    let shared = (await loadScenario(brandId, db.pool() as never)).assumptions;
    expect(shared.instock).toMatchObject({ worst: 0.7, base: 0.9, best: 0.95, pinned: true, updatedBy: "Tester" });
    await saveAssumptions(brandId, userId, [], ["instock"]);
    shared = (await loadScenario(brandId, db.pool() as never)).assumptions;
    expect(shared.instock.pinned).toBe(false);
  });

  it("moves a demo brand's history to today by whole days, leaving what people did since", async () => {
    const { keepDemoCurrent } = await import("@/lib/demo-clock");
    const asOf = new Date("2026-03-04T15:00:00Z"); // a Wednesday
    const demo = (await db.queryOne<{ id: string }>(
      `insert into brands (name, is_demo, demo_as_of) values ('Demo', true, $1) returning id`,
      [asOf],
    ))!.id;
    await db.query(
      `insert into orders (brand_id, channel, created_at) values ($1, 'online', $2), ($1, 'online', $3)`,
      [demo, new Date("2026-03-04T14:00:00Z"), new Date("2026-03-05T09:00:00Z")],
    );
    await db.query(`insert into suppliers (brand_id, name, created_at) values ($1, 'Mill', $2)`, [demo, asOf]);
    const supplier = (await db.queryOne<{ id: string }>(`select id from suppliers where brand_id = $1`, [demo]))!.id;
    await db.query(
      `insert into purchase_orders (brand_id, supplier_id, number, status, placed_at, expected_at, created_at)
       values ($1, $2, 'PO-1', 'placed', '2026-02-01', '2026-04-01', $3)`,
      [demo, supplier, asOf],
    );
    await db.query(`insert into inventory_snapshots (brand_id, week_start, variant_id, location_id, on_hand)
       select $1, '2026-03-02', v.id, l.id, 3 from variants v, locations l where v.brand_id = $2 and l.brand_id = $2 limit 1`, [demo, brandId]);

    // Less than a day later: nothing moves.
    expect(await keepDemoCurrent(demo, new Date("2026-03-05T14:59:00Z"))).toBe(0);
    // Ten and a half days later: ten whole days.
    expect(await keepDemoCurrent(demo, new Date("2026-03-15T03:00:00Z"))).toBe(10);
    const orders = await db.query<{ created_at: Date }>(`select created_at from orders where brand_id = $1 order by created_at`, [demo]);
    // The demo's own order moved ten days; the one made after demo_as_of did not.
    expect(orders.map((o) => o.created_at.toISOString())).toEqual(["2026-03-05T09:00:00.000Z", "2026-03-14T14:00:00.000Z"]);
    const po = await db.queryOne<{ placed_at: string; expected_at: string }>(
      `select placed_at::text, expected_at::text from purchase_orders where brand_id = $1`, [demo]);
    expect(po).toEqual({ placed_at: "2026-02-11", expected_at: "2026-04-11" });
    // Snapshots stay on Mondays: ten days rounds to one week.
    const snap = await db.queryOne<{ week_start: string }>(`select week_start::text from inventory_snapshots where brand_id = $1`, [demo]);
    if (snap) expect(snap.week_start).toBe("2026-03-09");
    const brand = await db.queryOne<{ demo_as_of: Date; demo_days_moved: number }>(`select demo_as_of, demo_days_moved from brands where id = $1`, [demo]);
    expect(brand!.demo_as_of.toISOString()).toBe("2026-03-14T15:00:00.000Z");
    expect(brand!.demo_days_moved).toBe(10);
    // Brands that are not demos never move.
    expect(await keepDemoCurrent(brandId, new Date("2030-01-01T00:00:00Z"))).toBe(0);
  });

  it("moves dated keys onto days that are still taken, and merges with what came after", async () => {
    const { keepDemoCurrent } = await import("@/lib/demo-clock");
    const asOf = new Date("2026-03-30T15:00:00Z"); // a Monday
    const demo = (await db.queryOne<{ id: string }>(
      `insert into brands (name, is_demo, demo_as_of) values ('Dense demo', true, $1) returning id`,
      [asOf],
    ))!.id;
    const product = (await db.queryOne<{ id: string }>(
      `insert into products (brand_id, title) values ($1, 'Tee') returning id`, [demo]))!.id;
    const variant = (await db.queryOne<{ id: string }>(
      `insert into variants (brand_id, product_id, size) values ($1, $2, 'M') returning id`, [demo, product]))!.id;
    const store = (await db.queryOne<{ id: string }>(
      `insert into locations (brand_id, name) values ($1, 'Store') returning id`, [demo]))!.id;
    // The same style in the same hour on 21 days in a row: any move lands on a day still taken.
    await db.query(
      `insert into engagement_buckets (brand_id, product_id, color, region_code, hour, source, views)
       select $1, $2, 'Black', 'CA-ON', $3::timestamptz - make_interval(days => d), 'pixel', 1
         from generate_series(0, 20) d`,
      [demo, product, new Date("2026-03-30T14:00:00Z")],
    );
    // One that came in after the demo's date, where a moved bucket will land.
    await db.query(
      `insert into engagement_buckets (brand_id, product_id, color, region_code, hour, source, views)
       values ($1, $2, 'Black', 'CA-ON', '2026-04-05T14:00:00Z', 'pixel', 10)`,
      [demo, product],
    );
    await db.query(
      `insert into inventory_snapshots (brand_id, week_start, variant_id, location_id, on_hand)
       select $1, '2026-03-30'::date - 7 * w, $2, $3, w from generate_series(0, 5) w`,
      [demo, variant, store],
    );
    await db.query(
      `insert into outreach_sends (brand_id, list_kind, person_ref, sent_on, held_back)
       select $1, 'second_order', 'p1', '2026-03-30'::date - d, false from generate_series(0, 9) d`,
      [demo],
    );

    expect(await keepDemoCurrent(demo, new Date("2026-04-05T16:00:00Z"))).toBe(6);
    const eng = await db.queryOne<{ n: number; views: number; at: number }>(
      `select count(*)::int as n, sum(views)::int as views,
              max(views) filter (where hour = '2026-04-05T14:00:00Z')::int as at
         from engagement_buckets where brand_id = $1`, [demo]);
    // 21 own buckets; the one moved onto 5 April merged with the 10 views already there.
    expect(eng).toEqual({ n: 21, views: 31, at: 11 });
    const snaps = await db.query<{ week_start: string; on_hand: number }>(
      `select week_start::text, on_hand from inventory_snapshots where brand_id = $1 order by week_start desc`, [demo]);
    expect(snaps.map((s) => [s.week_start, s.on_hand])[0]).toEqual(["2026-04-06", 0]);
    expect(snaps).toHaveLength(6);
    const sends = await db.queryOne<{ n: number; last: string }>(
      `select count(*)::int as n, max(sent_on)::text as last from outreach_sends where brand_id = $1`, [demo]);
    expect(sends).toEqual({ n: 10, last: "2026-04-05" });
  });

  it("counts one person across a shop record, a till record and a guest checkout, keeping no email or phone", async () => {
    const { ingestOrders } = await import("@/lib/shopify/ingest");
    const { resolvePeople, peopleStats } = await import("@/lib/marketing/identity");
    const brand = (await db.queryOne<{ id: string }>(`insert into brands (name) values ('People brand') returning id`))!.id;
    const order = (n: number, extra: Record<string, unknown>) => ({
      id: `gid://shopify/Order/9${n}`, name: `#9${n}`, createdAt: `2026-0${n}-01T12:00:00Z`, sourceName: "web", ...extra,
    });
    await ingestOrders(
      brand,
      lines([
        // Online, under her account.
        order(1, { customer: { id: "gid://shopify/Customer/501", defaultEmailAddress: { emailAddress: "Sheila.Cohen@example.com" }, defaultPhoneNumber: { phoneNumber: "+1 416 555 0101" } } }),
        // At the till, a second record under a misspelled name, same email.
        order(2, { sourceName: "pos", customer: { id: "gid://shopify/Customer/777", defaultEmailAddress: { emailAddress: "sheila.cohen@example.com " } } }),
        // A guest checkout with the same email, no account.
        order(3, { email: "SHEILA.COHEN@example.com" }),
        // Another record with a mistyped email but her phone.
        order(4, { customer: { id: "gid://shopify/Customer/888", defaultEmailAddress: { emailAddress: "sheila.cohen@exmaple.com" }, defaultPhoneNumber: { phoneNumber: "(416) 555-0101" } } }),
        // Someone else.
        order(5, { customer: { id: "gid://shopify/Customer/600", defaultEmailAddress: { emailAddress: "other@example.com" } } }),
      ]),
    );
    const stats = await resolvePeople(brand);
    expect(stats).toMatchObject({ records: 5, people: 2, merged: 3, multiRecordPeople: 1, byEmail: 2, byPhone: 1, guestOrdersMatched: 1 });
    const persons = await db.query<{ person_ref: string; n: number }>(
      `select person_ref, count(*)::int as n from orders where brand_id = $1 group by 1 order by 2 desc`, [brand]);
    expect(persons).toEqual([
      { person_ref: "gid://shopify/Customer/501", n: 4 },
      { person_ref: "gid://shopify/Customer/600", n: 1 },
    ]);
    // Nothing readable is kept: only salted keys.
    const dump = JSON.stringify(await db.query(`select * from customer_identities where brand_id = $1`, [brand]));
    expect(dump).not.toMatch(/sheila|example\.com|416/i);
    // A new order on the till record goes straight to her.
    await ingestOrders(brand, lines([order(6, { sourceName: "pos", customer: { id: "gid://shopify/Customer/777" } })]));
    const latest = await db.queryOne<{ person_ref: string }>(`select person_ref from orders where brand_id = $1 and shopify_id = 'gid://shopify/Order/96'`, [brand]);
    expect(latest!.person_ref).toBe("gid://shopify/Customer/501");
    expect((await peopleStats(brand)).people).toBe(2);
  });
  it("measures what Operator added: supplier savings, customers kept against the held-back group, and stock moved", async () => {
    const { supplierChoice, recordSends, customersKept, planningGain } = await import("@/lib/hub/value");
    const brand = (await db.queryOne<{ id: string }>(`insert into brands (name) values ('Value brand') returning id`))!.id;
    const now = new Date("2026-12-01T12:00:00Z");

    // Two suppliers make tees: one at 30% of retail, one at 35%.
    const product = (await db.queryOne<{ id: string }>(
      `insert into products (brand_id, title, category) values ($1, 'Tee', 'Tees') returning id`, [brand]))!.id;
    const variant = (await db.queryOne<{ id: string }>(
      `insert into variants (brand_id, product_id, title, size, price) values ($1, $2, 'Tee / M', 'M', 100) returning id`, [brand, product]))!.id;
    for (const [name, cost, units] of [["Cheap Mill", 30, 1000], ["Dear Mill", 35, 200]] as const) {
      const sup = (await db.queryOne<{ id: string }>(`insert into suppliers (brand_id, name) values ($1, $2) returning id`, [brand, name]))!.id;
      const po = (await db.queryOne<{ id: string }>(
        `insert into purchase_orders (brand_id, supplier_id, number, status, placed_at, expected_at, received_at)
         values ($1, $2, $3, 'received', '2026-06-01', '2026-09-01', '2026-09-04') returning id`, [brand, sup, `PO-${name}`]))!.id;
      await db.query(`insert into purchase_order_lines (brand_id, po_id, variant_id, quantity, received_qty, unit_cost) values ($1, $2, $3, $4, $4, $5)`,
        [brand, po, variant, units, cost]);
    }
    const choice = await supplierChoice(brand, now);
    expect(choice.categories).toHaveLength(1);
    expect(choice.categories[0]!.cheapest.name).toBe("Cheap Mill");
    // 1,000 units at $100 retail, 5 points cheaper: $5,000 saved; the dearer 200 would save $1,000 more.
    expect(choice.saved).toBeCloseTo(5000, 0);
    expect(choice.available).toBeCloseTo(1000, 0);

    // A list of 20 messaged and 10 held back; 10 messaged and 2 held back come back.
    const members = [...Array(30).keys()].map((i) => ({ ref: `p${i}`, heldBack: i >= 20 }));
    expect(await recordSends(brand, "second_order", members)).toBe(30);
    expect(await recordSends(brand, "second_order", members)).toBe(0); // once per person per 30 days
    const sentOn = (await db.queryOne<{ d: Date }>(`select min(sent_on) as d from outreach_sends where brand_id = $1`, [brand]))!.d;
    const back = [...Array(10).keys()].map((i) => `p${i}`).concat(["p20", "p21"]);
    for (const ref of back) {
      const o = (await db.queryOne<{ id: string }>(
        `insert into orders (brand_id, channel, created_at, customer_ref) values ($1, 'online', $2::date + 5, $3) returning id`, [brand, sentOn, ref]))!.id;
      await db.query(`insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount) values ($1, $2, $3, 1, 1, 100)`, [brand, o, variant]);
    }
    const kept = await customersKept(brand, new Date(new Date(sentOn).getTime() + 30 * 86_400_000));
    const so = kept.lists.find((l) => l.list === "second_order")!;
    expect(so).toMatchObject({ messaged: 20, held: 10, backMessaged: 10, backHeld: 2 });
    // 10 back against 20 × 20% expected: 6 kept, $600 of extra sales.
    expect(so.kept).toBeCloseTo(6, 5);
    expect(so.extraSales).toBeCloseTo(600, 5);

    // A replenishment sends 10 units to a store; 7 sell there within 4 weeks, 2 more after.
    const wh = (await db.queryOne<{ id: string }>(`insert into locations (brand_id, name, kind) values ($1, 'WH', 'warehouse') returning id`, [brand]))!.id;
    const store = (await db.queryOne<{ id: string }>(`insert into locations (brand_id, name, kind) values ($1, 'Store', 'store') returning id`, [brand]))!.id;
    const run = (await db.queryOne<{ id: string }>(
      `insert into allocation_runs (brand_id, kind, status, created_at, approved_at) values ($1, 'replenishment', 'sent', '2026-10-01', '2026-10-01') returning id`, [brand]))!.id;
    await db.query(
      `insert into allocation_lines (run_id, brand_id, variant_id, from_location_id, to_location_id, proposed_qty, approved_qty, status, reason)
       values ($1, $2, $3, $4, $5, 10, 10, 'approved', 'test')`, [run, brand, variant, wh, store]);
    for (const [day, qty] of [[5, 4], [20, 3], [40, 2]] as const) {
      const o = (await db.queryOne<{ id: string }>(
        `insert into orders (brand_id, channel, location_id, created_at) values ($1, 'pos', $2, '2026-10-01'::date + $3::int) returning id`, [brand, store, day]))!.id;
      await db.query(`insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount) values ($1, $2, $3, $4, $4, $5)`,
        [brand, o, variant, qty, qty * 90]);
    }
    const planning = await planningGain(brand, new Date("2026-11-20T00:00:00Z"));
    expect(planning).toMatchObject({ runs: 1, sent: 10, sold: 7 });
    expect(planning.sales).toBeCloseTo(630, 5);
  });
});
