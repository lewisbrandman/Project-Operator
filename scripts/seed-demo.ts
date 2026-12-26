import "./_env";
import { closePool, pool, query, queryOne } from "../src/lib/db";
import { hashPassword, randomToken } from "../src/lib/crypto";
import { ensureRegions } from "../src/lib/merch/load";

/**
 * Seeds a demo brand with 26 weeks of store and online sales, stock with real
 * stockouts, weekly snapshots, new drops, wholesale and suppliers, so every
 * screen has something to show before Shopify is connected. Safe to re-run:
 * it replaces the demo user's previous demo brand.
 *
 * With --catalog, the products are a real brand's (see scripts/catalog.ts);
 * the sales, stock, stores and suppliers are still made up.
 *
 *   npm run db:seed-demo -- [--email demo@operator.test]
 *   npm run db:seed-demo -- --catalog db/demo/psycho-bunny.json --brand "Psycho Bunny"
 */
import { readFileSync } from "node:fs";
import type { CatalogItem } from "./catalog";
import { seedDemoCustomers } from "./demo-customers";
import { spreadDemoRegions } from "./demo-regions";
import { setDemoLogo } from "./demo-logo";
import { seedDemoResults } from "./demo-results";
import { seedDemoEngagement } from "./demo-engagement";
import { seedStockPromise } from "./demo-stock-promise";
import { seedDemoVisits } from "./demo-visits";

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const catalog: CatalogItem[] | null = arg("--catalog") ? JSON.parse(readFileSync(arg("--catalog")!, "utf8")) : null;
const BRAND = arg("--brand") ?? "Harbour & Pine (demo)";
const WEEKS = 26;

// Deterministic randomness so the demo looks the same on every machine.
let seed = 20261217;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function poisson(mean: number) {
  if (mean <= 0) return 0;
  const limit = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= rand();
  } while (p > limit && k < 200);
  return k - 1;
}
const pick = <T,>(items: T[]) => items[Math.floor(rand() * items.length)]!;

const STORES: [string, string, number, string, string][] = [
  ["Fifth Avenue", "New York", 2.4, "US", "NY"],
  ["SoHo", "New York", 1.9, "US", "NY"],
  ["Yorkdale", "Toronto", 2.1, "CA", "ON"],
  ["Eaton Centre", "Toronto", 1.6, "CA", "ON"],
  ["Sainte-Catherine", "Montreal", 1.5, "CA", "QC"],
  ["Pacific Centre", "Vancouver", 1.3, "CA", "BC"],
  ["Michigan Avenue", "Chicago", 1.4, "US", "IL"],
  ["Aventura", "Miami", 1.2, "US", "FL"],
  ["Grove", "Los Angeles", 1.1, "US", "CA"],
  ["Scottsdale", "Phoenix", 0.8, "US", "AZ"],
  ["Rideau", "Ottawa", 0.7, "CA", "ON"],
  ["Outlet Vaughan", "Vaughan", 0.6, "CA", "ON"],
];
// Where online orders ship to, as if the brand allowed Operator to read the shipping province.
const ONLINE_REGIONS: [string, number][] = [
  ["CA-ON", 0.24], ["US-NY", 0.14], ["CA-QC", 0.1], ["US-CA", 0.1], ["CA-BC", 0.07], ["US-FL", 0.06],
  ["US-IL", 0.05], ["US-TX", 0.06], ["CA-AB", 0.05], ["US-AZ", 0.03], ["US-NJ", 0.04], ["US-MA", 0.03], ["", 0.03],
];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const CATEGORIES: { name: string; sizes: string[]; curve: number[]; price: number; styles: string[] }[] = [
  { name: "Tees", sizes: ["S", "M", "L", "XL", "XXL"], curve: [0.14, 0.3, 0.3, 0.18, 0.08], price: 58, styles: ["Classic Crew Tee", "Pocket Tee", "Heavyweight Tee", "Graphic Tee", "Long Sleeve Tee", "Slub Tee"] },
  { name: "Polos", sizes: ["S", "M", "L", "XL", "XXL"], curve: [0.12, 0.28, 0.32, 0.2, 0.08], price: 98, styles: ["Pique Polo", "Knit Polo", "Sport Polo", "Long Sleeve Polo"] },
  { name: "Sweatshirts", sizes: ["S", "M", "L", "XL", "XXL"], curve: [0.13, 0.29, 0.31, 0.19, 0.08], price: 128, styles: ["Fleece Hoodie", "Crewneck Sweatshirt", "Quarter Zip", "Zip Hoodie"] },
  { name: "Shorts", sizes: ["30", "32", "34", "36", "38"], curve: [0.14, 0.3, 0.3, 0.18, 0.08], price: 88, styles: ["Chino Short", "Swim Trunk", "Sweat Short"] },
  { name: "Outerwear", sizes: ["S", "M", "L", "XL"], curve: [0.15, 0.33, 0.33, 0.19], price: 248, styles: ["Coach Jacket", "Quilted Vest"] },
];
const COLOURS = ["Navy", "Black", "White", "Heather Grey", "Sand", "Forest", "Burgundy", "Sky"];

async function insertJson(sql: string, rows: unknown[], extra: unknown[] = []) {
  for (let i = 0; i < rows.length; i += 2000) {
    await query(sql, [...extra, JSON.stringify(rows.slice(i, i + 2000))]);
  }
}

async function main() {
  const email = (process.argv.includes("--email") ? process.argv[process.argv.indexOf("--email") + 1]! : "demo@operator.test").toLowerCase();

  await query(
    `delete from brands b where b.is_demo and (b.name = $1 or b.id in (
       select m.brand_id from memberships m join users u on u.id = m.user_id where u.email = $2))`,
    [BRAND, email],
  );
  const brand = (await queryOne<{ id: string }>(`insert into brands (name, is_demo) values ($1, true) returning id`, [BRAND]))!;
  const brandId = brand.id;

  // Locations
  const warehouse = (await queryOne<{ id: string }>(
    `insert into locations (brand_id, name, kind, city, country) values ($1, 'Central Warehouse', 'warehouse', 'Laval', 'CA') returning id`,
    [brandId],
  ))!.id;
  await query(`insert into locations (brand_id, name, kind, city, country) values ($1, 'Online Store', 'online', null, null)`, [brandId]);
  const stores: { id: string; strength: number; region: string }[] = [];
  for (const [name, city, strength, country, province] of STORES) {
    const row = await queryOne<{ id: string }>(
      `insert into locations (brand_id, name, kind, city, country, region) values ($1, $2, 'store', $3, $4, $5) returning id`,
      [brandId, name, city, country, province],
    );
    stores.push({ id: row!.id, strength, region: `${country}-${province}` });
  }
  const onlineRegion = () => {
    let r = rand();
    for (const [code, share] of ONLINE_REGIONS) {
      r -= share;
      if (r <= 0) return code || null;
    }
    return null;
  };

  // Products and variants: from a real catalog when one is given, else the made-up range.
  // New drops have no store history yet.
  type V = { id: string; size: string; share: number; price: number; popularity: number; isNew: boolean; productId: string; colour: string; situation: string | null; core: boolean };
  const variants: V[] = [];
  let skuCounter = 1000;
  for (const spec of productSpecs(catalog)) {
    const product = (await queryOne<{ id: string }>(
      `insert into products (brand_id, title, handle, product_type, category, status, season, tags, created_at_shopify, image_url)
       values ($1, $2, $3, $4, $4, 'ACTIVE', $5, $6, $7, $8) returning id`,
      [brandId, spec.title, spec.handle, spec.category, spec.isNew ? "SS27" : "FW26", spec.isNew ? ["SS27", "new"] : ["FW26"], spec.launched, spec.imageUrl],
    ))!;
    const shares = spec.shares ?? sizeShares(spec.sizes);
    // The two biggest sizes are the core a broken colour keeps.
    const coreSizes = new Set([...shares.keys()].sort((a, b) => shares[b]! - shares[a]!).slice(0, 2));
    for (const colour of spec.colours) {
      // A few colours are overbought (stock to clear) or broken online (sizes missing in the warehouse).
      const roll = spec.isNew ? 1 : rand();
      const situation = roll < 0.1 ? "broken" : roll < 0.2 ? "heavy" : null;
      const popularity = situation === "heavy" ? 0.15 + rand() * 0.15 : 0.25 + rand() * 1.1;
      for (const [i, size] of spec.sizes.entries()) {
        skuCounter += 1;
        const row = await queryOne<{ id: string }>(
          `insert into variants (brand_id, product_id, sku, title, color, size, price, unit_cost)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [brandId, product.id, spec.skuPrefix ? `${spec.skuPrefix}-${size}` : `HP-${skuCounter}`, `${colour} / ${size}`, colour, size, spec.price, Math.round(spec.price * 0.32)],
        );
        variants.push({ id: row!.id, size, share: shares[i]!, price: spec.price, popularity, isNew: spec.isNew, productId: product.id, colour, situation, core: coreSizes.has(i) });
      }
    }
  }

  // Simulate 26 weeks of selling with fortnightly replenishment, so stockouts happen.
  const now = new Date();
  const thisMonday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
  const weekStart = (weeksAgo: number) => new Date(thisMonday.getTime() - weeksAgo * 7 * 86400000);

  const orders: { id: string; channel: string; location_id: string | null; created_at: string; region_code: string | null }[] = [];
  const lines: { order_id: string; variant_id: string; quantity: number; net_quantity: number; net_amount: number }[] = [];
  const snapshots: { week_start: string; variant_id: string; location_id: string; on_hand: number }[] = [];
  const levels: { variant_id: string; location_id: string; available: number; on_hand: number; incoming: number }[] = [];
  const orderIdFor = new Map<string, { id: string; left: number }>();
  const regionOfStore = new Map(stores.map((s) => [s.id, s.region]));
  // Sales are rung up as baskets of a unit or a few, as customers buy them, so each order can belong to a customer.
  let basketSeed = 20261218;
  const basketRand = () => {
    basketSeed = (basketSeed + 0x6d2b79f5) | 0;
    let t = Math.imul(basketSeed ^ (basketSeed >>> 15), 1 | basketSeed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const basketSize = (online: boolean) => {
    const r = basketRand();
    return online ? (r < 0.55 ? 1 : r < 0.85 ? 2 : r < 0.96 ? 3 : 4) : r < 0.6 ? 1 : r < 0.88 ? 2 : 3;
  };
  const orderFor = (channel: string, locationId: string | null, day: Date) => {
    const region = locationId ? regionOfStore.get(locationId) ?? null : onlineRegion();
    const k = `${channel}|${locationId ?? region}|${day.toISOString().slice(0, 10)}`;
    let basket = orderIdFor.get(k);
    if (!basket || basket.left <= 0) {
      basket = { id: crypto.randomUUID(), left: basketSize(channel === "online") };
      orderIdFor.set(k, basket);
      const at = new Date(day.getTime() + (10 + basketRand() * 11) * 3600000);
      orders.push({ id: basket.id, channel, location_id: locationId, created_at: at.toISOString(), region_code: region });
    }
    basket.left -= 1;
    return basket.id;
  };
  const sell = (channel: string, locationId: string | null, weeksAgo: number, v: V, units: number) => {
    for (let u = 0; u < units; u++) {
      const day = new Date(weekStart(weeksAgo).getTime() + Math.floor(rand() * 7) * 86400000);
      lines.push({ order_id: orderFor(channel, locationId, day), variant_id: v.id, quantity: 1, net_quantity: 1, net_amount: v.price * (rand() < 0.15 ? 0.7 : 1) });
    }
  };

  let warehouseOut = 0;
  for (const v of variants) {
    if (v.isNew) continue;
    for (const store of stores) {
      // Smaller stores don't carry every option.
      if (rand() > 0.55 + store.strength * 0.2) continue;
      const weekly = 0.55 * store.strength * v.popularity * v.share * 5;
      const target = Math.max(2, Math.round(weekly * 5));
      let stock = target;
      for (let w = WEEKS; w >= 1; w--) {
        const trend = 1 + (WEEKS - w) * 0.01;
        const demand = poisson(weekly * trend);
        const sold = Math.min(stock, demand);
        stock -= sold;
        if (sold) sell("pos", store.id, w, v, sold);
        snapshots.push({ week_start: weekStart(w).toISOString().slice(0, 10), variant_id: v.id, location_id: store.id, on_hand: stock });
        // Replenished every other week, but not always fully: that is where stockouts come from.
        if (w % 2 === 0) stock += Math.max(0, Math.round((target - stock) * (rand() < 0.25 ? 0.3 : 1)));
      }
      // This week's position: some sizes run low so replenishment has work to do.
      const current = rand() < 0.35 ? Math.floor(rand() * 2) : stock;
      levels.push({ variant_id: v.id, location_id: store.id, available: current, on_hand: current, incoming: 0 });
    }
    for (let w = WEEKS; w >= 1; w--) {
      const units = poisson(1.4 * v.popularity * v.share * 5);
      if (units) sell("online", null, w, v, units);
    }
    let wh = Math.round(v.popularity * v.share * 420 * (0.3 + rand())) + (rand() < 0.1 ? 0 : 4);
    if (v.situation === "heavy") wh = Math.round(wh * 6 + 60);
    if (v.situation === "broken" && !v.core) wh = 0;
    if (wh === 0) warehouseOut += 1;
    levels.push({ variant_id: v.id, location_id: warehouse, available: wh, on_hand: wh, incoming: 0 });
  }
  // This week so far, sale by sale, so the site's regional order has something to react to.
  // Each region has two local favourites that sell four times as well there.
  const regionsInPlay = [...new Set([...stores.map((s) => s.region), ...ONLINE_REGIONS.map(([c]) => c).filter(Boolean)])];
  const sellable = variants.filter((v) => !v.isNew || rand() < 0.8);
  const options = [...new Set(sellable.map((v) => `${v.productId}|${v.colour}`))];
  const favourites = new Map(regionsInPlay.map((r) => [r, new Set([pick(options), pick(options)])]));
  const liveStart = Math.min(thisMonday.getTime(), now.getTime() - 72 * 3600000);
  // New drops are online only until they are allocated to stores.
  const inStores = sellable.filter((v) => !v.isNew);
  const pickVariant = (region: string | null, store: boolean) => {
    const favs = region ? favourites.get(region) : undefined;
    const pool = store ? inStores : sellable;
    for (let tries = 0; tries < 40; tries++) {
      const v = pick(pool);
      const weight = v.popularity * v.share * 5 * (favs?.has(`${v.productId}|${v.colour}`) ? 4 : 1) * (v.isNew ? 1.6 : 1);
      if (rand() < weight / 8) return v;
    }
    return pick(pool);
  };
  let liveUnits = 0;
  for (let t = liveStart; t < now.getTime(); t += 3600000) {
    const hour = new Date(t).getUTCHours();
    const open = hour >= 14 || hour <= 2; // roughly 10am to 10pm on the east coast
    const channels: { locationId: string | null; region: string | null; rate: number }[] = [
      ...stores.map((s) => ({ locationId: s.id, region: s.region, rate: open ? s.strength * 0.9 : 0 })),
      { locationId: null, region: null, rate: open ? 3.2 : 1.1 },
    ];
    for (const c of channels) {
      const n = poisson(c.rate);
      for (let i = 0; i < n; i++) {
        const at = new Date(t + Math.floor(rand() * 3600000));
        if (at > now) continue;
        const region = c.locationId ? c.region : onlineRegion();
        const v = pickVariant(region, !!c.locationId);
        const id = crypto.randomUUID();
        orders.push({ id, channel: c.locationId ? "pos" : "online", location_id: c.locationId, created_at: at.toISOString(), region_code: region });
        lines.push({ order_id: id, variant_id: v.id, quantity: 1, net_quantity: 1, net_amount: v.price });
        liveUnits += 1;
      }
    }
  }

  // Wholesale: three specialty accounts each reorder every third week, in turn, at half of retail.
  const core = variants.filter((v) => !v.isNew);
  for (const [a, account] of ["Northbound Outfitters (demo)", "Coastline Menswear (demo)", "Lakeshore Supply (demo)"].entries()) {
    for (let w = WEEKS - a; w >= 1; w -= 3) {
      const id = crypto.randomUUID();
      const at = new Date(weekStart(w).getTime() + (1 + Math.floor(rand() * 4)) * 86400000 + 15 * 3600000);
      orders.push({ id, channel: "wholesale", location_id: null, created_at: at.toISOString(), region_code: null });
      const picked = new Set<V>();
      while (picked.size < 10) picked.add(pick(core));
      for (const v of picked) {
        const qty = 4 + Math.floor(rand() * 9);
        lines.push({ order_id: id, variant_id: v.id, quantity: qty, net_quantity: qty, net_amount: Math.round(v.price * 0.5 * qty * 100) / 100 });
      }
    }
  }

  // New drops: warehouse stock only.
  for (const v of variants.filter((x) => x.isNew)) {
    const units = Math.round(v.share * 300 * (0.6 + rand()));
    levels.push({ variant_id: v.id, location_id: warehouse, available: units, on_hand: units, incoming: 0 });
  }

  await insertJson(
    `insert into orders (id, brand_id, channel, location_id, created_at, name, region_code)
     select r.id, $1, r.channel, r.location_id, r.created_at, null, r.region_code
       from jsonb_to_recordset($2::jsonb) as r(id uuid, channel text, location_id uuid, created_at timestamptz, region_code text)`,
    orders,
    [brandId],
  );
  await insertJson(
    `insert into order_lines (brand_id, order_id, variant_id, quantity, net_quantity, net_amount)
     select $1, r.order_id, r.variant_id, r.quantity, r.net_quantity, r.net_amount
       from jsonb_to_recordset($2::jsonb) as r(order_id uuid, variant_id uuid, quantity int, net_quantity int, net_amount numeric)`,
    lines,
    [brandId],
  );
  await insertJson(
    `insert into inventory_snapshots (brand_id, week_start, variant_id, location_id, on_hand)
     select $1, r.week_start, r.variant_id, r.location_id, r.on_hand
       from jsonb_to_recordset($2::jsonb) as r(week_start date, variant_id uuid, location_id uuid, on_hand int)`,
    snapshots,
    [brandId],
  );
  await insertJson(
    `insert into inventory_levels (brand_id, variant_id, location_id, available, on_hand, incoming)
     select $1, r.variant_id, r.location_id, r.available, r.on_hand, r.incoming
       from jsonb_to_recordset($2::jsonb) as r(variant_id uuid, location_id uuid, available int, on_hand int, incoming int)`,
    levels,
    [brandId],
  );
  // A wholesale order holding back some core stock.
  const committed = variants.filter((v) => !v.isNew).slice(0, 40);
  await insertJson(
    `insert into wholesale_commitments (brand_id, variant_id, quantity, ship_end, account_name)
     select $1, r.variant_id, r.quantity, current_date + 30, 'Specialty account (demo)'
       from jsonb_to_recordset($2::jsonb) as r(variant_id uuid, quantity int)`,
    committed.map((v) => ({ variant_id: v.id, quantity: 6 })),
    [brandId],
  );

  const supplierCount = await seedSuppliers(brandId, variants, now);

  const regions = await ensureRegions(brandId);
  // Made-up online engagement, as the Operator pixel would count it, ending in these online orders.
  const engagement = await seedDemoEngagement(brandId, now);
  // Made-up customers behind the store and online orders, then their scores.
  const customers = await seedDemoCustomers(brandId, now);
  // Made-up anonymous visits to the site.
  const visits = await seedDemoVisits(brandId, now);
  // Stock stories for the Stock promise rule: a key size out online, and a style running low.
  const promises = await seedStockPromise(brandId);
  // What Operator's methods did: second suppliers, lists with held-back groups, past replenishments.
  const results = await seedDemoResults(brandId, now);
  // The biggest markets beyond the store provinces, given a share of the made-up online activity.
  const spread = await spreadDemoRegions(brandId, now);
  // A merchandiser's call to show: the newest drop pinned everywhere.
  const pinned = await queryOne<{ id: string }>(
    `select p.id from products p where p.brand_id = $1 and 'new' = any(p.tags) order by p.created_at_shopify desc, p.title limit 1`,
    [brandId],
  );
  if (pinned) {
    await query(`insert into merch_overrides (brand_id, product_id, action, note) values ($1, $2, 'pin', 'Launch week')`, [brandId, pinned.id]);
  }

  await setDemoLogo(pool());

  // The made-up history reads as of now; the demo clock moves it forward each day after.
  await query(`update brands set demo_as_of = $2, demo_days_moved = 0 where id = $1`, [brandId, now]);

  const password = process.env.DEMO_PASSWORD || randomToken(12);
  const user = await queryOne<{ id: string }>(
    `insert into users (email, name, password_hash) values ($1, 'Demo User', $2)
     on conflict (email) do update set password_hash = excluded.password_hash returning id`,
    [email, await hashPassword(password)],
  );
  await query(`insert into memberships (user_id, brand_id, role) values ($1, $2, 'owner') on conflict do nothing`, [user!.id, brandId]);

  console.log(`Seeded ${BRAND}: ${stores.length} stores, ${variants.length} SKUs, ${orders.length} orders, ${lines.length} units sold.`);
  console.log(`${warehouseOut} SKUs are out of stock in the warehouse. ${liveUnits} units sold this week so far, across ${regions.length} regions. ${supplierCount} suppliers. ${engagement.buckets} engagement buckets.`);
  console.log(`${customers.customers} demo customers on ${customers.identified} of ${customers.orders} orders; ${customers.scored} scored. ${visits.visits} site visits.`);
  console.log(`${spread.regions} more regions given ${spread.orders} online orders and ${spread.visits} visits.`);
  for (const line of promises) console.log(`Stock promise: ${line}`);
  console.log(`Results: ${results.alternates} second-source orders, ${results.sends} list sends (${results.lifted} came back because of them), ${results.runs} weekly replenishments.`);
  console.log(`Sign in as ${email}${process.env.DEMO_PASSWORD ? " with DEMO_PASSWORD" : ` with password: ${password}`}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closePool);

/**
 * Fictional suppliers, each making one category, with a year of purchase
 * orders: most delivered on time, one mill often late, and open orders in
 * every stage. Their history is written to the audit log as it would have
 * happened, so each supplier page has a story to tell.
 */
async function seedSuppliers(
  brandId: string,
  variants: { id: string; productId: string; colour: string; share: number; price: number; isNew: boolean }[],
  now: Date,
) {
  const SUPPLIERS = [
    { name: "Andes Pima Knitters", country: "PE", city: "Lima", categories: ["Tees", "Polos"], lead: 105, deposit: 30, balance: 30, currency: "USD", incoterm: "FOB", moq: 300, lateness: 0.15 },
    { name: "Douro Jersey Works", country: "PT", city: "Porto", categories: ["Sweatshirts", "Fleece", "Sweaters"], lead: 75, deposit: 40, balance: 45, currency: "EUR", incoterm: "FOB", moq: 200, lateness: 0.1 },
    { name: "Meghna Woven", country: "BD", city: "Dhaka", categories: ["Shorts", "Pants", "Shirts"], lead: 120, deposit: 20, balance: 60, currency: "USD", incoterm: "FOB", moq: 500, lateness: 0.6 },
    { name: "Harbourline Outerwear", country: "VN", city: "Ho Chi Minh City", categories: ["Outerwear", "Swim"], lead: 140, deposit: 30, balance: 30, currency: "USD", incoterm: "FOB", moq: 250, lateness: 0.25 },
    { name: "Bosphorus Trims", country: "TR", city: "Istanbul", categories: [], lead: 45, deposit: 50, balance: 30, currency: "EUR", incoterm: "DAP", moq: 1000, lateness: 0 },
  ];
  const DELAYS = ["Fabric late from the mill", "Dye lot rejected, re-dyeing", "Port congestion", "Factory holiday", "Trims arrived late"];
  const DAY = 86400000;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const audit: { actor: string; action: string; subject: string; details: Record<string, unknown>; at: string }[] = [];
  const poRows: Record<string, unknown>[] = [];
  const lineRows: Record<string, unknown>[] = [];
  let seq = 0;

  for (const s of SUPPLIERS) {
    const sup = (await queryOne<{ id: string }>(
      `insert into suppliers (brand_id, name, kind, status, country, city, contact_name, lead_time_days, deposit_pct, balance_days, currency, incoterm, moq_units, notes)
       values ($1, $2, $3, $4, $5, $6, 'Production desk', $7, $8, $9, $10, $11, $12, $13) returning id`,
      [brandId, s.name, s.categories.length ? "factory" : "trims", s.categories.length ? "active" : "onboarding", s.country, s.city, s.lead, s.deposit, s.balance, s.currency, s.incoterm, s.moq,
        s.categories.length ? `Makes our ${s.categories.join(" and ").toLowerCase()}.` : "Labels and buttons for SS27; samples approved, first order pending."],
    ))!.id;
    audit.push({ actor: "system", action: "supplier.created", subject: `supplier:${sup}`, details: { name: s.name }, at: new Date(now.getTime() - 400 * DAY).toISOString() });
    if (!s.categories.length) continue;
    await query(`update products set supplier_id = $1 where brand_id = $2 and category = any($3)`, [sup, brandId, s.categories]);

    const options = new Map<string, typeof variants>();
    const mine = await query<{ id: string }>(`select id from products where supplier_id = $1`, [sup]);
    const mineIds = new Set(mine.map((m) => m.id));
    for (const v of variants.filter((x) => mineIds.has(x.productId))) {
      const k = `${v.productId}|${v.colour}`;
      options.set(k, [...(options.get(k) ?? []), v]);
    }
    const all = [...options.values()];
    const coreOptions = all.filter((o) => !o[0]!.isNew);
    const newOptions = all.filter((o) => o[0]!.isNew);

    // Delivered orders over the last year, then one order in each open stage.
    const plans: { expected: Date; status: string; options: typeof all }[] = [];
    for (let weeksAgo = 50; weeksAgo >= 4; weeksAgo -= 7 + Math.floor(rand() * 4)) {
      plans.push({ expected: new Date(now.getTime() - weeksAgo * 7 * DAY), status: "received", options: [pick(coreOptions), pick(coreOptions)] });
    }
    plans.push({ expected: new Date(now.getTime() + (s.lateness >= 0.5 ? -6 : 6 + Math.floor(rand() * 14)) * DAY), status: "shipped", options: [pick(coreOptions), pick(coreOptions)] });
    plans.push({ expected: new Date(now.getTime() + (35 + Math.floor(rand() * 30)) * DAY), status: "in_production", options: [pick(coreOptions), pick(coreOptions)] });
    plans.push({ expected: new Date(now.getTime() + (s.lead - 10) * DAY), status: "placed", options: newOptions.length ? newOptions.slice(0, 2) : [pick(coreOptions)] });

    for (const plan of plans) {
      seq += 1;
      const id = crypto.randomUUID();
      const number = `PO-${String(plan.expected.getUTCFullYear()).slice(-2)}-${String(seq).padStart(4, "0")}`;
      const expected = plan.expected;
      const placed = new Date(expected.getTime() - s.lead * DAY);
      const exFactory = new Date(expected.getTime() - 21 * DAY);
      const late = plan.status === "received" && rand() < s.lateness;
      const delay = late ? 8 + Math.floor(rand() * 18) : Math.floor(rand() * 5) - 2;
      const received = plan.status === "received" ? new Date(expected.getTime() + delay * DAY) : null;
      const shipped = plan.status === "received" || plan.status === "shipped" ? new Date(exFactory.getTime() + (late ? delay : 0) * DAY) : null;
      const finalExpected = late ? new Date(expected.getTime() + (delay - 2) * DAY) : expected;
      poRows.push({
        id, supplier_id: sup, number, status: plan.status, season: expected > now ? "SS27" : "FW26",
        placed_at: iso(placed), ex_factory_date: iso(exFactory), expected_at: iso(plan.status === "received" ? expected : finalExpected),
        shipped_at: shipped && shipped <= now ? iso(shipped) : null, received_at: received ? iso(received) : null,
      });
      for (const option of plan.options) {
        const units = s.moq / 2 + Math.floor(rand() * s.moq);
        const sizes = splitShares(units, option.map((v) => v.share));
        option.forEach((v, i) => {
          if (sizes[i]! > 0 && !lineRows.some((l) => l.po_id === id && l.variant_id === v.id)) {
            lineRows.push({ po_id: id, variant_id: v.id, quantity: sizes[i], received_qty: plan.status === "received" ? sizes[i] : 0, unit_cost: Math.round(v.price * 0.32 * 100) / 100 });
          }
        });
      }
      const subject = `po:${id}`;
      audit.push({ actor: "system", action: "po.placed", subject, details: { number, expectedAt: iso(expected) }, at: placed.toISOString() });
      if (plan.status !== "placed") audit.push({ actor: "system", action: "po.in_production", subject, details: { number }, at: new Date(placed.getTime() + 14 * DAY).toISOString() });
      if (late || (plan.status === "shipped" && finalExpected < now)) {
        audit.push({
          actor: "system", action: "po.expected.moved", subject,
          details: { number, from: iso(expected), to: iso(late ? finalExpected : expected), reason: pick(DELAYS) },
          at: new Date(exFactory.getTime() - 5 * DAY).toISOString(),
        });
      }
      if (shipped && shipped <= now) audit.push({ actor: "system", action: "po.shipped", subject, details: { number }, at: shipped.toISOString() });
      if (received) audit.push({ actor: "system", action: "po.received", subject, details: { number }, at: received.toISOString() });
    }
  }

  await query(
    `insert into purchase_orders (id, brand_id, supplier_id, number, status, season, placed_at, ex_factory_date, expected_at, shipped_at, received_at)
     select r.id, $1, r.supplier_id, r.number, r.status, r.season, r.placed_at, r.ex_factory_date, r.expected_at, r.shipped_at, r.received_at
       from jsonb_to_recordset($2::jsonb) as r(id uuid, supplier_id uuid, number text, status text, season text, placed_at date,
            ex_factory_date date, expected_at date, shipped_at date, received_at date)`,
    [brandId, JSON.stringify(poRows)],
  );
  await query(
    `insert into purchase_order_lines (brand_id, po_id, variant_id, quantity, received_qty, unit_cost)
     select $1, r.po_id, r.variant_id, r.quantity, r.received_qty, r.unit_cost
       from jsonb_to_recordset($2::jsonb) as r(po_id uuid, variant_id uuid, quantity int, received_qty int, unit_cost numeric)`,
    [brandId, JSON.stringify(lineRows)],
  );
  await query(
    `insert into audit_log (brand_id, actor, action, subject, details, at)
     select $1, r.actor, r.action, r.subject, r.details, r.at
       from jsonb_to_recordset($2::jsonb) as r(actor text, action text, subject text, details jsonb, at timestamptz)`,
    [brandId, JSON.stringify(audit.filter((a) => new Date(a.at) <= now))],
  );
  return SUPPLIERS.length;
}

function splitShares(total: number, shares: number[]) {
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const parts = shares.map((s) => Math.floor((s / sum) * total));
  let left = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % parts.length, left--) parts[i]! += 1;
  return parts;
}

type ProductSpec = {
  title: string;
  handle: string;
  category: string;
  isNew: boolean;
  launched: Date;
  imageUrl: string | null;
  colours: string[];
  sizes: string[];
  shares?: number[];
  price: number;
  skuPrefix: string | null;
};

/** One product per colourway from a real catalog, or the made-up range with two or three colours a style. */
function productSpecs(items: CatalogItem[] | null): ProductSpec[] {
  const daysAgo = (min: number, spread: number) => new Date(Date.now() - (min + Math.floor(rand() * spread)) * 86400000);
  if (items) {
    return items.map((item) => ({
      title: item.title,
      handle: item.handle,
      category: item.category,
      isNew: item.isNew,
      launched: item.isNew ? daysAgo(3, 10) : daysAgo(160, 60),
      imageUrl: item.imageUrl,
      colours: [item.colour],
      sizes: item.sizes,
      price: item.price,
      skuPrefix: item.styleCode ? `${item.styleCode}-${item.colour.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase()}` : null,
    }));
  }
  return CATEGORIES.flatMap((cat) =>
    cat.styles.map((style, si) => {
      const isNew = si === cat.styles.length - 1;
      return {
        title: style,
        handle: slug(style),
        category: cat.name,
        isNew,
        launched: isNew ? daysAgo(3, 10) : daysAgo(160, 60),
        imageUrl: null,
        colours: [...COLOURS].sort(() => rand() - 0.5).slice(0, 2 + Math.floor(rand() * 2)),
        sizes: cat.sizes,
        shares: cat.curve,
        price: cat.price,
        skuPrefix: null,
      };
    }),
  );
}

/** How a size run usually sells: most in M and L, little at the ends. */
function sizeShares(sizes: string[]): number[] {
  const known: Record<string, number> = { XXS: 0.02, XS: 0.06, S: 0.15, M: 0.28, L: 0.27, XL: 0.14, XXL: 0.06, XXXL: 0.02 };
  const raw = sizes.every((s) => s in known)
    ? sizes.map((s) => known[s]!)
    : sizes.map((_, i) => Math.exp(-(((i - (sizes.length - 1) / 2) / Math.max(1, sizes.length / 3)) ** 2)));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((r) => r / sum);
}
