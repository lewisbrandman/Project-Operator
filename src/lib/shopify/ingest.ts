import { query, queryOne, type Queryable } from "../db";
import { guestRef, identityKey, identitySalt, upsertIdentities, type IdentityRecord } from "../marketing/identity";
import {
  gidType,
  mapInventoryLevel,
  mapOrder,
  mapOrderLine,
  mapOrderWebhook,
  mapFlatMedia,
  mapProduct,
  mapVariant,
  type LevelRow,
  type OrderLineRow,
  type OrderRow,
  type ProductRow,
  type VariantRow,
} from "./mappers";

type Line = Record<string, unknown>;
const BATCH = 500;

// --- Products and variants ----------------------------------------------------

export async function ingestProducts(brandId: string, lines: AsyncIterable<Line>, db?: Queryable) {
  const productIds = new Map<string, string>(); // shopify gid -> uuid
  let products: ProductRow[] = [];
  let variants: VariantRow[] = [];
  let counts = { products: 0, variants: 0 };

  const flush = async () => {
    if (products.length) {
      const rows = await query<{ id: string; shopify_id: string }>(
        `insert into products (brand_id, shopify_id, title, handle, product_type, vendor, status, tags, category, season,
                               created_at_shopify, image_url)
         select $1, r.shopify_id, r.title, r.handle, r.product_type, r.vendor, r.status,
                coalesce(array(select jsonb_array_elements_text(r.tags)), '{}'), r.category, r.season, r.created_at, r.image_url
           from jsonb_to_recordset($2::jsonb) as r(shopify_id text, title text, handle text, product_type text, vendor text,
                status text, tags jsonb, category text, season text, created_at timestamptz, image_url text)
         on conflict (brand_id, shopify_id) do update set
           title = excluded.title, handle = excluded.handle, product_type = excluded.product_type, vendor = excluded.vendor,
           status = excluded.status, tags = excluded.tags, category = excluded.category,
           season = coalesce(excluded.season, products.season), created_at_shopify = excluded.created_at_shopify,
           image_url = excluded.image_url
         returning id, shopify_id`,
        [brandId, JSON.stringify(products)],
        db,
      );
      for (const row of rows) productIds.set(row.shopify_id, row.id);
      counts.products += products.length;
      products = [];
    }
    const ready = variants.filter((v) => productIds.has(v.product_shopify_id));
    variants = variants.filter((v) => !productIds.has(v.product_shopify_id));
    if (ready.length) {
      await query(
        `insert into variants (brand_id, product_id, shopify_id, inventory_item_id, sku, title, color, size, price, unit_cost)
         select $1, r.product_id, r.shopify_id, r.inventory_item_id, r.sku, r.title, r.color, r.size, r.price, r.unit_cost
           from jsonb_to_recordset($2::jsonb) as r(product_id uuid, shopify_id text, inventory_item_id text, sku text,
                title text, color text, size text, price numeric, unit_cost numeric)
         on conflict (brand_id, shopify_id) do update set
           product_id = excluded.product_id, inventory_item_id = excluded.inventory_item_id, sku = excluded.sku,
           title = excluded.title, color = excluded.color, size = excluded.size, price = excluded.price,
           unit_cost = excluded.unit_cost`,
        [brandId, JSON.stringify(ready.map((v) => ({ ...v, product_id: productIds.get(v.product_shopify_id) })))],
        db,
      );
      counts.variants += ready.length;
    }
  };

  // The hub shows each product lying flat: a product's photos follow it in the file, so the
  // flat one is kept here and written over the featured photo once every product is in.
  const flat = new Map<string, string>();
  for await (const line of lines) {
    const type = gidType(line.id);
    if (type === "Product") products.push(mapProduct(line));
    else if (type === "ProductVariant") variants.push(mapVariant(line));
    else if (type === "MediaImage") {
      const photo = mapFlatMedia(line);
      if (photo && !flat.has(photo.product_shopify_id)) flat.set(photo.product_shopify_id, photo.url);
    }
    if (products.length + variants.length >= BATCH) await flush();
  }
  await flush();
  if (flat.size) {
    await query(
      `update products p set image_url = r.url
         from jsonb_to_recordset($2::jsonb) as r(shopify_id text, url text)
        where p.brand_id = $1 and p.shopify_id = r.shopify_id`,
      [brandId, JSON.stringify([...flat].map(([shopify_id, url]) => ({ shopify_id, url })))],
      db,
    );
  }
  return counts;
}

// --- Inventory levels -----------------------------------------------------------

export async function ingestInventory(brandId: string, lines: AsyncIterable<Line>, db?: Queryable) {
  const variantByItem = new Map(
    (
      await query<{ id: string; inventory_item_id: string }>(
        `select id, inventory_item_id from variants where brand_id = $1 and inventory_item_id is not null`,
        [brandId],
        db,
      )
    ).map((r) => [r.inventory_item_id, r.id]),
  );
  const locationByGid = new Map(
    (
      await query<{ id: string; shopify_id: string }>(
        `select id, shopify_id from locations where brand_id = $1 and shopify_id is not null`,
        [brandId],
        db,
      )
    ).map((r) => [r.shopify_id, r.id]),
  );

  let batch: (LevelRow & { variant_id: string; location_id: string })[] = [];
  let written = 0;
  let skipped = 0;
  const flush = async () => {
    if (!batch.length) return;
    await query(
      `insert into inventory_levels (brand_id, variant_id, location_id, available, on_hand, committed, incoming, updated_at)
       select $1, r.variant_id, r.location_id, r.available, r.on_hand, r.committed, r.incoming, now()
         from jsonb_to_recordset($2::jsonb) as r(variant_id uuid, location_id uuid, available int, on_hand int, committed int, incoming int)
       on conflict (variant_id, location_id) do update set
         available = excluded.available, on_hand = excluded.on_hand, committed = excluded.committed,
         incoming = excluded.incoming, updated_at = now()`,
      [brandId, JSON.stringify(batch)],
      db,
    );
    written += batch.length;
    batch = [];
  };

  for await (const line of lines) {
    if (gidType(line.id) !== "InventoryLevel") continue;
    const level = mapInventoryLevel(line);
    const variantId = level && variantByItem.get(level.inventory_item_id);
    const locationId = level && locationByGid.get(level.location_shopify_id);
    if (!level || !variantId || !locationId) {
      skipped += 1;
      continue;
    }
    batch.push({ ...level, variant_id: variantId, location_id: locationId });
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  return { levels: written, skipped };
}

// --- Orders -------------------------------------------------------------------------

/**
 * Turns each order's email and phone into salted keys on its customer record,
 * gives a guest checkout a record of its own keyed by its email, and drops the
 * email and phone. Returns the orders without them.
 */
async function withIdentities(brandId: string, salt: string, orders: OrderRow[], db?: Queryable): Promise<OrderRow[]> {
  const records: IdentityRecord[] = [];
  const out = orders.map(({ contact, ...order }) => {
    if (!contact || order.channel === "wholesale") return order;
    const emailKey = identityKey(salt, "email", contact.email);
    const phoneKey = identityKey(salt, "phone", contact.phone);
    const ref = order.customer_ref ?? (emailKey ? guestRef(emailKey) : null);
    if (ref) records.push({ ref, source: order.customer_ref ? "shopify" : "guest", emailKey, phoneKey });
    return { ...order, customer_ref: ref };
  });
  await upsertIdentities(brandId, records, db);
  return out;
}

/** "CA-ON" for a location with a province, the country code alone otherwise. */
const LOCATION_REGION = `case when country is null then null when region is null or region = '' then upper(country)
                         else upper(country) || '-' || upper(regexp_replace(region, '^[A-Za-z]{2}-', '')) end`;

/** The customer id, unless the shop asked for that customer to be erased. Expects the brand in $1. */
const KEPT_CUSTOMER = (ref: string) =>
  `case when ${ref} is null or exists (select 1 from customer_redactions cr where cr.brand_id = $1 and cr.ref_hash = encode(sha256(convert_to(${ref}, 'UTF8')), 'hex'))
        then null else ${ref} end`;

export async function ingestOrders(brandId: string, lines: AsyncIterable<Line>, db?: Queryable) {
  const variantByGid = new Map(
    (await query<{ id: string; shopify_id: string }>(`select id, shopify_id from variants where brand_id = $1`, [brandId], db)).map(
      (r) => [r.shopify_id, r.id],
    ),
  );
  const locationByGid = new Map(
    (
      await query<{ id: string; shopify_id: string; region_code: string | null }>(
        `select id, shopify_id, ${LOCATION_REGION} as region_code from locations where brand_id = $1 and shopify_id is not null`,
        [brandId],
        db,
      )
    ).map((r) => [r.shopify_id, r]),
  );
  const orderIds = new Map<string, string>();
  let orders: OrderRow[] = [];
  let orderLines: OrderLineRow[] = [];
  const counts = { orders: 0, lines: 0 };
  let salt: string | null = null;

  const flush = async () => {
    if (orders.length) {
      if (orders.some((o) => o.contact)) {
        salt ??= await identitySalt(brandId, db);
        orders = await withIdentities(brandId, salt, orders, db);
      }
      const rows = await query<{ id: string; shopify_id: string }>(
        `insert into orders (brand_id, shopify_id, name, channel, location_id, created_at, cancelled_at, region_code, customer_ref)
         select $1, r.shopify_id, r.name, r.channel, r.location_id, r.created_at, r.cancelled_at, r.region_code, ${KEPT_CUSTOMER("r.customer_ref")}
           from jsonb_to_recordset($2::jsonb) as r(shopify_id text, name text, channel text, location_id uuid,
                created_at timestamptz, cancelled_at timestamptz, region_code text, customer_ref text)
         on conflict (brand_id, shopify_id) do update set
           name = excluded.name, channel = excluded.channel, location_id = excluded.location_id,
           cancelled_at = excluded.cancelled_at, region_code = coalesce(excluded.region_code, orders.region_code),
           customer_ref = excluded.customer_ref
         returning id, shopify_id`,
        [
          brandId,
          JSON.stringify(
            orders.map((o) => {
              const location = o.location_shopify_id ? locationByGid.get(o.location_shopify_id) : undefined;
              return { ...o, location_id: location?.id ?? null, region_code: location?.region_code ?? o.ship_region_code };
            }),
          ),
        ],
        db,
      );
      for (const row of rows) orderIds.set(row.shopify_id, row.id);
      counts.orders += orders.length;
      orders = [];
    }
    const ready = orderLines.filter((l) => orderIds.has(l.order_shopify_id));
    orderLines = orderLines.filter((l) => !orderIds.has(l.order_shopify_id));
    if (ready.length) {
      await query(
        `insert into order_lines (brand_id, order_id, shopify_id, variant_id, quantity, net_quantity, net_amount)
         select $1, r.order_id, r.shopify_id, r.variant_id, r.quantity, r.net_quantity, r.net_amount
           from jsonb_to_recordset($2::jsonb) as r(order_id uuid, shopify_id text, variant_id uuid, quantity int,
                net_quantity int, net_amount numeric)
         on conflict (brand_id, shopify_id) do update set
           variant_id = excluded.variant_id, quantity = excluded.quantity, net_quantity = excluded.net_quantity,
           net_amount = excluded.net_amount`,
        [
          brandId,
          JSON.stringify(
            ready.map((l) => ({
              ...l,
              order_id: orderIds.get(l.order_shopify_id),
              variant_id: l.variant_shopify_id ? variantByGid.get(l.variant_shopify_id) ?? null : null,
            })),
          ),
        ],
        db,
      );
      counts.lines += ready.length;
    }
  };

  for await (const line of lines) {
    const type = gidType(line.id);
    if (type === "Order") orders.push(mapOrder(line));
    else if (type === "LineItem") orderLines.push(mapOrderLine(line));
    if (orders.length + orderLines.length >= BATCH) await flush();
  }
  await flush();
  return counts;
}

/**
 * One order from the orders/create webhook, written at once so the sale can
 * move its style up the site in its region within seconds. The nightly sync
 * later overwrites it with the full record, refunds included.
 */
export async function ingestOrderWebhook(
  brandId: string,
  body: Record<string, unknown>,
  options: { shippingRegion: boolean; contact?: boolean },
  db?: Queryable,
) {
  const mapped = mapOrderWebhook(body, options);
  const lines = mapped.lines;
  const order = mapped.order.contact ? (await withIdentities(brandId, await identitySalt(brandId, db), [mapped.order], db))[0]! : mapped.order;
  const row = await queryOne<{ id: string }>(
    `insert into orders (brand_id, shopify_id, name, channel, location_id, created_at, cancelled_at, region_code, customer_ref)
     select $1, $2::text, $3::text, $4::text, l.id, $6::timestamptz, $7::timestamptz, coalesce(${LOCATION_REGION.replace(/\b(country|region)\b/g, "l.$1")}, $8::text),
            ${KEPT_CUSTOMER("$9::text")}
       from (select 1) one
       left join locations l on l.brand_id = $1 and l.shopify_id = $5::text
     on conflict (brand_id, shopify_id) do update set
       name = excluded.name, channel = excluded.channel, location_id = excluded.location_id,
       cancelled_at = excluded.cancelled_at, region_code = coalesce(excluded.region_code, orders.region_code),
       customer_ref = coalesce(excluded.customer_ref, orders.customer_ref)
     returning id`,
    [brandId, order.shopify_id, order.name, order.channel, order.location_shopify_id, order.created_at, order.cancelled_at, order.ship_region_code, order.customer_ref],
    db,
  );
  if (lines.length) {
    await query(
      `insert into order_lines (brand_id, order_id, shopify_id, variant_id, quantity, net_quantity, net_amount)
       select $1, $2, r.shopify_id, v.id, r.quantity, r.net_quantity, r.net_amount
         from jsonb_to_recordset($3::jsonb) as r(shopify_id text, variant_shopify_id text, quantity int, net_quantity int, net_amount numeric)
         left join variants v on v.brand_id = $1 and v.shopify_id = r.variant_shopify_id
       on conflict (brand_id, shopify_id) do update set
         variant_id = excluded.variant_id, quantity = excluded.quantity, net_quantity = excluded.net_quantity,
         net_amount = excluded.net_amount`,
      [brandId, row!.id, JSON.stringify(lines)],
      db,
    );
  }
  return { orderId: row!.id, channel: order.channel, lines: lines.length };
}

/** Copies today's on-hand into this week's snapshot; run nightly, the last run in a week wins. */
export async function snapshotInventory(brandId: string, db?: Queryable) {
  const rows = await query<{ count: string }>(
    `with ins as (
       insert into inventory_snapshots (brand_id, week_start, variant_id, location_id, on_hand)
       select brand_id, date_trunc('week', now())::date, variant_id, location_id, on_hand
         from inventory_levels where brand_id = $1
       on conflict (week_start, variant_id, location_id) do update set on_hand = excluded.on_hand
       returning 1)
     select count(*)::text as count from ins`,
    [brandId],
    db,
  );
  return Number(rows[0]?.count ?? 0);
}
