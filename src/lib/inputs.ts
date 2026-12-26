import { queryOne, type Queryable } from "./db";

/**
 * The seven inputs every brand plugs in. Each tab runs on some of them; the
 * first five come from Shopify (the pixel is Operator's own, on Shopify), the
 * last two from the Suppliers tab or a file, and Shopify B2B or NuORDER.
 */
export type InputId = "products" | "sales" | "stock" | "customers" | "visits" | "purchase_orders" | "wholesale";

export const INPUTS: { id: InputId; name: string; holds: string; from: string }[] = [
  { id: "products", name: "Products", holds: "Style, colour, size, price, unit cost", from: "Shopify" },
  { id: "sales", name: "Sales", holds: "Every store and online order, with discounts and returns", from: "Shopify" },
  { id: "stock", name: "Stock", holds: "Units at the warehouse and each store", from: "Shopify" },
  { id: "customers", name: "Customers", holds: "Who placed each order", from: "Shopify" },
  { id: "visits", name: "Site visits", holds: "Product views and adds to cart", from: "Operator pixel" },
  { id: "purchase_orders", name: "Purchase orders", holds: "Supplier, cost, units, due and landed dates", from: "Suppliers tab or a file" },
  { id: "wholesale", name: "Wholesale orders", holds: "Account, units, price, ship date", from: "Shopify B2B or NuORDER" },
];

export type TabKey = "hub" | "allocation" | "merchandising" | "suppliers" | "finance" | "marketing";

export const TAB_INPUTS: Record<TabKey, InputId[]> = {
  hub: ["products", "sales", "stock", "customers", "visits", "purchase_orders", "wholesale"],
  marketing: ["sales", "customers", "visits", "products", "stock"],
  merchandising: ["products", "sales", "stock", "visits"],
  allocation: ["products", "sales", "stock", "purchase_orders"],
  finance: ["products", "sales", "stock", "purchase_orders", "wholesale"],
  suppliers: ["products", "purchase_orders", "sales"],
};

/** In the order of the tabs across the top. */
export const TAB_NAME: Record<TabKey, string> = {
  hub: "Hub",
  marketing: "Marketing",
  merchandising: "Merchandising",
  allocation: "Allocation",
  finance: "Finance",
  suppliers: "Suppliers",
};

export type InputState = { id: InputId; state: "ready" | "partial" | "missing"; note: string };

const pct = (v: number) => `${Math.round(v * 100)}%`;
const n = (v: number) => new Intl.NumberFormat("en-US").format(v);

/** Whether this brand has each input, with one short line on what is there or missing. */
export async function inputStates(brandId: string, db?: Queryable): Promise<Record<InputId, InputState>> {
  const r = await queryOne<{
    products: number;
    variants: number;
    costed: number;
    orders90: number;
    first_order: Date | null;
    stores: number;
    stocked_locations: number;
    snapshot_weeks: number;
    retail90: number;
    with_customer90: number;
    pos90: number;
    pos_with_customer90: number;
    visits30: number;
    engagement30: number;
    pos12: number;
    suppliers: number;
    wholesale12: number;
  }>(
    `select
       (select count(*) from products where brand_id = $1)::int as products,
       (select count(*) from variants where brand_id = $1)::int as variants,
       (select count(*) from variants where brand_id = $1 and unit_cost is not null and unit_cost > 0)::int as costed,
       (select count(*) from orders where brand_id = $1 and channel in ('online', 'pos') and created_at >= now() - interval '90 days')::int as orders90,
       (select min(created_at) from orders where brand_id = $1 and channel in ('online', 'pos')) as first_order,
       (select count(*) from locations where brand_id = $1 and kind = 'store')::int as stores,
       (select count(distinct location_id) from inventory_levels where brand_id = $1)::int as stocked_locations,
       (select count(distinct week_start) from inventory_snapshots where brand_id = $1)::int as snapshot_weeks,
       (select count(*) from orders where brand_id = $1 and channel in ('online', 'pos') and created_at >= now() - interval '90 days')::int as retail90,
       (select count(*) from orders where brand_id = $1 and channel in ('online', 'pos') and customer_ref is not null and created_at >= now() - interval '90 days')::int as with_customer90,
       (select count(*) from orders where brand_id = $1 and channel = 'pos' and created_at >= now() - interval '90 days')::int as pos90,
       (select count(*) from orders where brand_id = $1 and channel = 'pos' and customer_ref is not null and created_at >= now() - interval '90 days')::int as pos_with_customer90,
       (select count(*) from shopper_visits where brand_id = $1 and started_at >= now() - interval '30 days')::int as visits30,
       (select count(*) from engagement_buckets where brand_id = $1 and hour >= now() - interval '30 days')::int as engagement30,
       (select count(*) from purchase_orders where brand_id = $1 and placed_at >= current_date - 365)::int as pos12,
       (select count(*) from suppliers where brand_id = $1)::int as suppliers,
       (select count(*) from orders where brand_id = $1 and channel = 'wholesale' and created_at >= now() - interval '365 days')::int as wholesale12`,
    [brandId],
    db,
  );
  if (!r) throw new Error("No brand");
  const weeksOfSales = r.first_order ? Math.floor((Date.now() - new Date(r.first_order).getTime()) / (7 * 86_400_000)) : 0;
  const costShare = r.variants ? r.costed / r.variants : 0;
  const customerShare = r.retail90 ? r.with_customer90 / r.retail90 : 0;
  const tillShare = r.pos90 ? r.pos_with_customer90 / r.pos90 : 0;

  return {
    products: !r.products
      ? { id: "products", state: "missing", note: "Connect Shopify" }
      : costShare < 0.9
        ? { id: "products", state: "partial", note: `${n(r.products)} styles · unit cost on ${pct(costShare)} of sizes` }
        : { id: "products", state: "ready", note: `${n(r.products)} styles · ${n(r.variants)} sizes, costed` },
    sales: !r.orders90
      ? { id: "sales", state: "missing", note: "No orders in 90 days" }
      : weeksOfSales < 104
        ? { id: "sales", state: "partial", note: `${n(weeksOfSales)} weeks on file · two years for seasons` }
        : { id: "sales", state: "ready", note: `${n(weeksOfSales)} weeks on file` },
    stock: !r.stocked_locations
      ? { id: "stock", state: "missing", note: "No stock levels yet" }
      : r.snapshot_weeks < 8
        ? { id: "stock", state: "partial", note: `${n(r.stocked_locations)} locations · ${n(r.snapshot_weeks)} weekly snapshots, 8 for in-stock` }
        : { id: "stock", state: "ready", note: `${n(r.stocked_locations)} locations · ${n(r.snapshot_weeks)} weeks of snapshots` },
    customers: !r.with_customer90
      ? { id: "customers", state: "missing", note: "No customer on any order" }
      : r.stores > 0 && tillShare < 0.5
        ? { id: "customers", state: "partial", note: `On ${pct(customerShare)} of orders · ${pct(tillShare)} at the till` }
        : { id: "customers", state: "ready", note: `On ${pct(customerShare)} of orders` },
    visits: !r.visits30 && !r.engagement30
      ? { id: "visits", state: "missing", note: "Turn on the Operator pixel" }
      : { id: "visits", state: "ready", note: `${n(r.visits30)} visits in 30 days` },
    purchase_orders: !r.pos12
      ? { id: "purchase_orders", state: "missing", note: "Add orders on the Suppliers tab" }
      : { id: "purchase_orders", state: "ready", note: `${n(r.pos12)} orders in 12 months · ${n(r.suppliers)} suppliers` },
    wholesale: !r.wholesale12
      ? { id: "wholesale", state: "missing", note: "None in 12 months" }
      : { id: "wholesale", state: "ready", note: `${n(r.wholesale12)} orders in 12 months` },
  };
}

export async function inputsFor(brandId: string, tab: TabKey, db?: Queryable) {
  const states = await inputStates(brandId, db);
  return TAB_INPUTS[tab].map((id) => ({ ...INPUTS.find((i) => i.id === id)!, ...states[id] }));
}

/** Which tabs use each input. */
export function tabsUsing(id: InputId): TabKey[] {
  return (Object.keys(TAB_INPUTS) as TabKey[]).filter((t) => TAB_INPUTS[t].includes(id));
}

export type InputRow = Awaited<ReturnType<typeof inputsFor>>[number];
