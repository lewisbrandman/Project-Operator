import { audit } from "../audit";
import { query, queryOne } from "../db";
import { env } from "../env";
import { enqueueJob, type Job } from "../jobs";
import { warmPageCaches } from "../warm";
import { purgeOldVisits } from "../marketing/visits";
import { ensureRegions } from "../merch/load";
import { fetchBulkStatus, startBulkQuery, streamJsonl, type BulkKind } from "./bulk";
import { adminGraphql } from "./client";
import { ingestInventory, ingestOrderWebhook, ingestOrders, ingestProducts, snapshotInventory } from "./ingest";
import { classifyLocation } from "./mappers";
import { BULK_INVENTORY, BULK_PRODUCTS, LOCATIONS, bulkOrdersSince } from "./queries";
import type { ShopRecord } from "./tokens";
import { keepAllDemosCurrent } from "../demo-clock";

/**
 * How far back the first sync reads orders: three years, so the customer-base
 * audit can set this year beside last and tell new customers from returning
 * ones. Orders older than 60 days need the read_all_orders scope.
 */
const ORDER_HISTORY_WEEKS = 156;
const POLL_EVERY_MS = 60_000;

async function shopById(shopId: string): Promise<ShopRecord> {
  const row = await queryOne<{ id: string; brand_id: string; shop_domain: string }>(
    `select id, brand_id, shop_domain from shops where id = $1 and uninstalled_at is null`,
    [shopId],
  );
  if (!row) throw new Error(`Shop ${shopId} not found or uninstalled`);
  return { id: row.id, brandId: row.brand_id, domain: row.shop_domain };
}

export async function syncLocations(shop: ShopRecord) {
  let after: string | null = null;
  let count = 0;
  do {
    const data: {
      locations: {
        nodes: {
          id: string;
          name: string;
          isActive: boolean;
          fulfillsOnlineOrders: boolean;
          address: { city: string | null; provinceCode: string | null; countryCode: string | null } | null;
        }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await adminGraphql(shop, LOCATIONS, { after });
    for (const node of data.locations.nodes) {
      // A location's kind is only guessed on first sight; after that, people own it.
      await query(
        `insert into locations (brand_id, shopify_id, name, kind, is_active, city, region, country)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (brand_id, shopify_id) do update set
           name = excluded.name, is_active = excluded.is_active, city = excluded.city,
           region = excluded.region, country = excluded.country`,
        [
          shop.brandId,
          node.id,
          node.name,
          classifyLocation(node),
          node.isActive,
          node.address?.city ?? null,
          node.address?.provinceCode ?? null,
          node.address?.countryCode ?? null,
        ],
      );
      count += 1;
    }
    after = data.locations.pageInfo.hasNextPage ? data.locations.pageInfo.endCursor : null;
  } while (after);
  return count;
}

/** Job "shopify.sync": locations now, then products, stock and orders as bulk queries. */
export async function runSync(job: Job) {
  const shop = await shopById(String(job.payload.shopId));
  const full = job.payload.full === true;
  const locations = await syncLocations(shop);
  await ensureRegions(shop.brandId);
  const last = await queryOne<{ last_synced_at: Date | null }>(`select last_synced_at from shops where id = $1`, [shop.id]);
  const since =
    full || !last?.last_synced_at
      ? new Date(Date.now() - ORDER_HISTORY_WEEKS * 7 * 24 * 3600 * 1000)
      : new Date(last.last_synced_at.getTime() - 24 * 3600 * 1000); // a day's overlap

  const started: Record<BulkKind, string> = {
    products: await startBulkQuery(shop, "products", BULK_PRODUCTS),
    inventory: await startBulkQuery(shop, "inventory", BULK_INVENTORY),
    orders: await startBulkQuery(shop, "orders", bulkOrdersSince(since, { shippingRegion: env().SHOPIFY_READ_SHIPPING_REGION, contact: env().SHOPIFY_READ_CUSTOMER_CONTACT })),
  };
  for (const id of Object.values(started)) {
    await enqueueJob("shopify.bulk.poll", { shopId: shop.id, bulkOperationId: id }, {
      brandId: shop.brandId,
      runAt: new Date(Date.now() + POLL_EVERY_MS),
    });
  }
  await query(`update shops set last_synced_at = now() where id = $1`, [shop.id]);
  await audit({ brandId: shop.brandId, actor: "system", action: "shopify.sync.started", subject: shop.domain, details: { locations, since } });
}

/**
 * Job "shopify.bulk.poll": checks a bulk operation and ingests it once complete.
 * Runs on the finish webhook and on a timer, since webhook delivery isn't guaranteed.
 * Stock and orders wait for products, so every row can find its variant.
 */
export async function pollBulkOperation(job: Job) {
  const shop = await shopById(String(job.payload.shopId));
  const id = String(job.payload.bulkOperationId);
  const op = await queryOne<{ kind: BulkKind; ingested_at: Date | null; created_at: Date }>(
    `select kind, ingested_at, created_at from bulk_operations where id = $1`,
    [id],
  );
  if (!op || op.ingested_at) return;

  const status = await fetchBulkStatus(shop, id);
  await query(`update bulk_operations set status = $2, error_code = $3, object_count = $4, url = $5, completed_at = $6 where id = $1`, [
    id,
    status.status,
    status.errorCode,
    status.objectCount,
    status.url,
    status.completedAt,
  ]);

  const retry = () =>
    enqueueJob("shopify.bulk.poll", job.payload, { brandId: shop.brandId, runAt: new Date(Date.now() + POLL_EVERY_MS) });

  if (status.status === "CREATED" || status.status === "RUNNING" || status.status === "CANCELING") return void (await retry());
  if (status.status !== "COMPLETED") {
    await audit({ brandId: shop.brandId, actor: "system", action: "shopify.bulk.failed", subject: id, details: { ...status } });
    return;
  }

  if (op.kind !== "products") {
    const productsPending = await queryOne(
      `select 1 from bulk_operations where brand_id = $1 and kind = 'products' and ingested_at is null and created_at <= $2`,
      [shop.brandId, op.created_at],
    );
    if (productsPending) return void (await retry());
  }

  const lines = status.url ? streamJsonl(status.url) : (async function* () {})();
  const counts =
    op.kind === "products"
      ? await ingestProducts(shop.brandId, lines)
      : op.kind === "inventory"
        ? await ingestInventory(shop.brandId, lines)
        : await ingestOrders(shop.brandId, lines);
  if (op.kind === "inventory") await snapshotInventory(shop.brandId);
  await query(`update bulk_operations set ingested_at = now() where id = $1`, [id]);
  // New orders mean new customer scores.
  if (op.kind === "orders") await enqueueJob("marketing.refresh", {}, { brandId: shop.brandId });
  await audit({ brandId: shop.brandId, actor: "system", action: `shopify.bulk.ingested`, subject: op.kind, details: counts });
}

/** Job "shopify.webhook": handles a verified webhook outside the request. */
export async function handleWebhook(job: Job) {
  const topic = String(job.payload.topic);
  const domain = String(job.payload.shop);
  const body = (job.payload.body ?? {}) as Record<string, unknown>;
  const shopRow = await queryOne<{ id: string; brand_id: string }>(`select id, brand_id from shops where shop_domain = $1`, [domain]);
  if (!shopRow) return;

  if (topic === "app/uninstalled") {
    await query(
      `update shops set uninstalled_at = now(), access_token_enc = null, refresh_token_enc = null where id = $1`,
      [shopRow.id],
    );
    await audit({ brandId: shopRow.brand_id, actor: "shopify", action: "shopify.uninstalled", subject: domain });
  } else if (topic === "bulk_operations/finish") {
    await enqueueJob("shopify.bulk.poll", { shopId: shopRow.id, bulkOperationId: String(body.admin_graphql_api_id) }, {
      brandId: shopRow.brand_id,
    });
  } else if (topic === "orders/create") {
    await ingestOrderWebhook(shopRow.brand_id, body, { shippingRegion: env().SHOPIFY_READ_SHIPPING_REGION, contact: env().SHOPIFY_READ_CUSTOMER_CONTACT });
  } else if (topic === "inventory_levels/update") {
    // The payload uses REST ids and carries only "available".
    await query(
      `update inventory_levels il set available = $4, updated_at = now()
         from variants v, locations l
        where il.variant_id = v.id and il.location_id = l.id
          and v.brand_id = $1 and v.inventory_item_id = $2 and l.shopify_id = $3`,
      [
        shopRow.brand_id,
        `gid://shopify/InventoryItem/${body.inventory_item_id}`,
        `gid://shopify/Location/${body.location_id}`,
        Number(body.available ?? 0),
      ],
    );
  }
}

/** Job "nightly": incremental sync for every connected shop, plus a stock snapshot. */
export async function runNightly() {
  const shops = await query<{ id: string; brand_id: string }>(
    `select id, brand_id from shops where uninstalled_at is null and access_token_enc is not null`,
  );
  for (const shop of shops) await enqueueJob("shopify.sync", { shopId: shop.id }, { brandId: shop.brand_id });
  // Demo brands move to today first, so their made-up visits are not purged as old.
  await keepAllDemosCurrent();
  // Anonymous visits are kept 30 days, no longer.
  await purgeOldVisits();
  // Slow summaries ready before anyone opens a tab.
  await warmPageCaches();
}
