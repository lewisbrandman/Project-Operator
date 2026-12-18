/**
 * Pure mappings from Shopify GraphQL nodes (as they appear in bulk JSONL) to
 * Operator rows. Kept free of I/O so they can be tested on their own.
 */

export type ProductRow = {
  shopify_id: string;
  title: string;
  handle: string | null;
  product_type: string | null;
  vendor: string | null;
  status: string | null;
  tags: string[];
  category: string;
  season: string | null;
  created_at: string | null;
};

export type VariantRow = {
  shopify_id: string;
  product_shopify_id: string;
  inventory_item_id: string | null;
  sku: string | null;
  title: string | null;
  color: string | null;
  size: string;
  price: number | null;
  unit_cost: number | null;
};

export type LevelRow = {
  inventory_item_id: string;
  location_shopify_id: string;
  available: number;
  on_hand: number;
  committed: number;
  incoming: number;
};

export type OrderRow = {
  shopify_id: string;
  name: string | null;
  channel: "online" | "pos" | "wholesale" | "other";
  location_shopify_id: string | null;
  created_at: string;
  cancelled_at: string | null;
};

export type OrderLineRow = {
  shopify_id: string;
  order_shopify_id: string;
  variant_shopify_id: string | null;
  quantity: number;
  net_quantity: number;
  net_amount: number;
};

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Json | null => (v && typeof v === "object" ? (v as Json) : null);

/** "gid://shopify/ProductVariant/42" → "ProductVariant" */
export function gidType(gid: unknown): string | null {
  const match = typeof gid === "string" ? /^gid:\/\/shopify\/([A-Za-z]+)\//.exec(gid) : null;
  return match ? match[1]! : null;
}

/** Season codes such as SS26, FW25, AW 2026 or "Spring 2026" found in tags. */
export function parseSeason(tags: string[]): string | null {
  for (const tag of tags) {
    const code = /^(SS|FW|AW|PF|RE|HO)[\s-]?(\d{2}|\d{4})$/i.exec(tag.trim());
    if (code) return `${code[1]!.toUpperCase()}${code[2]!.slice(-2)}`;
    const word = /^(spring|summer|fall|autumn|winter|holiday)[\s-]?(\d{4})$/i.exec(tag.trim());
    if (word) return `${word[1]![0]!.toUpperCase()}${word[1]!.slice(1).toLowerCase()} ${word[2]}`;
  }
  return null;
}

export function splitOptions(selectedOptions: unknown): { color: string | null; size: string } {
  const options = Array.isArray(selectedOptions) ? (selectedOptions as Json[]) : [];
  let color: string | null = null;
  let size: string | null = null;
  for (const option of options) {
    const name = String(option.name ?? "").trim().toLowerCase();
    const value = str(option.value);
    if (!value) continue;
    if (/^(colou?r|colorway|shade)$/.test(name)) color = value;
    else if (/^(size|sizes|waist|fit size)$/.test(name)) size = value;
  }
  return { color, size: size ?? "One size" };
}

export function mapProduct(node: Json): ProductRow {
  const tags = Array.isArray(node.tags) ? (node.tags as unknown[]).filter((t): t is string => typeof t === "string") : [];
  const productType = str(node.productType);
  return {
    shopify_id: String(node.id),
    title: str(node.title) ?? "Untitled",
    handle: str(node.handle),
    product_type: productType,
    vendor: str(node.vendor),
    status: str(node.status),
    tags,
    category: productType ?? "Uncategorised",
    season: parseSeason(tags),
    created_at: str(node.createdAt),
  };
}

export function mapVariant(node: Json): VariantRow {
  const { color, size } = splitOptions(node.selectedOptions);
  const item = obj(node.inventoryItem);
  return {
    shopify_id: String(node.id),
    product_shopify_id: String(node.__parentId),
    inventory_item_id: str(item?.id),
    sku: str(node.sku),
    title: str(node.title),
    color,
    size,
    price: num(node.price),
    unit_cost: num(obj(item?.unitCost)?.amount),
  };
}

export function mapInventoryLevel(node: Json): LevelRow | null {
  const location = str(obj(node.location)?.id);
  const item = str(node.__parentId);
  if (!location || !item) return null;
  const q = new Map<string, number>();
  for (const entry of Array.isArray(node.quantities) ? (node.quantities as Json[]) : []) {
    q.set(String(entry.name), num(entry.quantity) ?? 0);
  }
  return {
    inventory_item_id: item,
    location_shopify_id: location,
    available: q.get("available") ?? 0,
    on_hand: q.get("on_hand") ?? 0,
    committed: q.get("committed") ?? 0,
    incoming: q.get("incoming") ?? 0,
  };
}

/** POS sales carry a retail location or the "pos" source; company buyers are wholesale. */
export function classifyChannel(node: Json): OrderRow["channel"] {
  if (obj(node.purchasingEntity)?.__typename === "PurchasingCompany") return "wholesale";
  if (str(obj(node.retailLocation)?.id) || node.sourceName === "pos") return "pos";
  if (typeof node.sourceName === "string") return "online";
  return "other";
}

export function mapOrder(node: Json): OrderRow {
  return {
    shopify_id: String(node.id),
    name: str(node.name),
    channel: classifyChannel(node),
    location_shopify_id: str(obj(node.retailLocation)?.id),
    created_at: String(node.createdAt),
    cancelled_at: str(node.cancelledAt),
  };
}

export function mapOrderLine(node: Json): OrderLineRow {
  const quantity = num(node.quantity) ?? 0;
  const current = num(node.currentQuantity) ?? quantity;
  const total = num(obj(obj(node.discountedTotalSet)?.shopMoney)?.amount) ?? 0;
  return {
    shopify_id: String(node.id),
    order_shopify_id: String(node.__parentId),
    variant_shopify_id: str(obj(node.variant)?.id),
    quantity,
    net_quantity: current,
    // Pro-rate the line's value to what remains after removals and refunds.
    net_amount: quantity > 0 ? Math.round((total * current * 100) / quantity) / 100 : 0,
  };
}

/** A first guess at what a location is; people can correct it in settings. */
export function classifyLocation(node: { name: string; fulfillsOnlineOrders?: boolean }): "store" | "warehouse" | "online" {
  if (/(warehouse|distribution|\bdc\b|fulfil+ment|3pl|depot)/i.test(node.name)) return "warehouse";
  if (/(online|e-?com|web ?store)/i.test(node.name)) return "online";
  return "store";
}
