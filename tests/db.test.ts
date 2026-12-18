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
      { id: "gid://shopify/Product/10", title: "Crew Tee", productType: "Tees", tags: ["FW26"], status: "ACTIVE" },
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
    expect(regions.map((r) => r.code)).toEqual(["US-NY", "CA-ON"]);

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
});
