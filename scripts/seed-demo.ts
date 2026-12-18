import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { hashPassword, randomToken } from "../src/lib/crypto";
import { ensureRegions } from "../src/lib/merch/load";

/**
 * Seeds a fictional demo brand with 26 weeks of store and online sales, stock
 * with real stockouts, weekly snapshots and a few new drops, so every screen
 * has something to show before Shopify is connected. Safe to re-run: it
 * replaces the previous demo brand.
 *
 *   npm run db:seed-demo -- [--email demo@operator.test]
 */

const BRAND = "Harbour & Pine (demo)";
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

  await query(`delete from brands where name = $1 and is_demo`, [BRAND]);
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

  // Products and variants. The last style of each category is a new drop with no store history.
  type V = { id: string; size: string; share: number; price: number; popularity: number; isNew: boolean; productId: string; colour: string; situation: string | null; sizeIndex: number };
  const variants: V[] = [];
  let skuCounter = 1000;
  for (const cat of CATEGORIES) {
    for (const [si, style] of cat.styles.entries()) {
      const isNew = si === cat.styles.length - 1;
      const launched = new Date(Date.now() - (isNew ? 3 + Math.floor(rand() * 10) : 160 + Math.floor(rand() * 60)) * 86400000);
      const product = (await queryOne<{ id: string }>(
        `insert into products (brand_id, title, handle, product_type, category, status, season, tags, created_at_shopify)
         values ($1, $2, $3, $4, $4, 'ACTIVE', $5, $6, $7) returning id`,
        [brandId, style, slug(style), cat.name, isNew ? "SS27" : "FW26", isNew ? ["SS27", "new"] : ["FW26"], launched],
      ))!;
      const colours = [...COLOURS].sort(() => rand() - 0.5).slice(0, 2 + Math.floor(rand() * 2));
      for (const colour of colours) {
        // A few colours are overbought (stock to clear) or broken online (sizes missing in the warehouse).
        const roll = isNew ? 1 : rand();
        const situation = roll < 0.1 ? "broken" : roll < 0.2 ? "heavy" : null;
        const popularity = situation === "heavy" ? 0.15 + rand() * 0.15 : 0.25 + rand() * 1.1;
        for (const [i, size] of cat.sizes.entries()) {
          skuCounter += 1;
          const row = await queryOne<{ id: string }>(
            `insert into variants (brand_id, product_id, sku, title, color, size, price, unit_cost)
             values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
            [brandId, product.id, `HP-${skuCounter}`, `${colour} / ${size}`, colour, size, cat.price, Math.round(cat.price * 0.32)],
          );
          variants.push({ id: row!.id, size, share: cat.curve[i]!, price: cat.price, popularity, isNew, productId: product.id, colour, situation, sizeIndex: i });
        }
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
  const orderIdFor = new Map<string, string>();
  const regionOfStore = new Map(stores.map((s) => [s.id, s.region]));
  const orderFor = (channel: string, locationId: string | null, day: Date) => {
    const region = locationId ? regionOfStore.get(locationId) ?? null : onlineRegion();
    const k = `${channel}|${locationId ?? region}|${day.toISOString().slice(0, 10)}`;
    let id = orderIdFor.get(k);
    if (!id) {
      id = crypto.randomUUID();
      orderIdFor.set(k, id);
      const at = new Date(day.getTime() + (10 + Math.floor(rand() * 9)) * 3600000);
      orders.push({ id, channel, location_id: locationId, created_at: at.toISOString(), region_code: region });
    }
    return id;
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
    if (v.situation === "broken" && v.sizeIndex !== 1 && v.sizeIndex !== 2) wh = 0;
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
  const pickVariant = (region: string | null) => {
    const favs = region ? favourites.get(region) : undefined;
    for (let tries = 0; tries < 40; tries++) {
      const v = pick(sellable);
      const weight = v.popularity * v.share * 5 * (favs?.has(`${v.productId}|${v.colour}`) ? 4 : 1) * (v.isNew ? 1.6 : 1);
      if (rand() < weight / 8) return v;
    }
    return pick(sellable);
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
        const v = pickVariant(region);
        const id = crypto.randomUUID();
        orders.push({ id, channel: c.locationId ? "pos" : "online", location_id: c.locationId, created_at: at.toISOString(), region_code: region });
        lines.push({ order_id: id, variant_id: v.id, quantity: 1, net_quantity: 1, net_amount: v.price });
        liveUnits += 1;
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

  const regions = await ensureRegions(brandId);
  // A merchandiser's call to show: the newest outerwear drop pinned everywhere.
  const pinned = await queryOne<{ id: string }>(
    `select p.id from products p where p.brand_id = $1 and p.category = 'Outerwear' and 'new' = any(p.tags) limit 1`,
    [brandId],
  );
  if (pinned) {
    await query(`insert into merch_overrides (brand_id, product_id, action, note) values ($1, $2, 'pin', 'Launch week')`, [brandId, pinned.id]);
  }

  const password = process.env.DEMO_PASSWORD || randomToken(12);
  const user = await queryOne<{ id: string }>(
    `insert into users (email, name, password_hash) values ($1, 'Demo User', $2)
     on conflict (email) do update set password_hash = excluded.password_hash returning id`,
    [email, await hashPassword(password)],
  );
  await query(`insert into memberships (user_id, brand_id, role) values ($1, $2, 'owner') on conflict do nothing`, [user!.id, brandId]);

  console.log(`Seeded ${BRAND}: ${stores.length} stores, ${variants.length} SKUs, ${orders.length} orders, ${lines.length} units sold.`);
  console.log(`${warehouseOut} SKUs are out of stock in the warehouse. ${liveUnits} units sold this week so far, across ${regions.length} regions.`);
  console.log(`Sign in as ${email}${process.env.DEMO_PASSWORD ? " with DEMO_PASSWORD" : ` with password: ${password}`}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closePool);
