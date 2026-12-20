import { regionCode } from "../merch/regions";
import { isFlatImage } from "../product-images";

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
  image_url: string | null;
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
  /** "CA-ON" from the shipping address, only when the brand allows Operator to read it. */
  ship_region_code: string | null;
  /** Shopify's customer id and nothing else about them; null for guests and wholesale. */
  customer_ref: string | null;
  /**
   * The email and phone, only when the brand lets Operator match one person's
   * records. Held in memory just long enough to make salted keys (see
   * marketing/identity.ts) and never written anywhere.
   */
  contact?: { email: string | null; phone: string | null };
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
    image_url: str(obj(obj(obj(node.featuredMedia)?.preview)?.image)?.url),
  };
}

/**
 * A product photo line from the bulk query ("gid://shopify/MediaImage/…"). Returns the product
 * and the photo's url when the photo shows the product lying flat, else null.
 */
export function mapFlatMedia(node: Json): { product_shopify_id: string; url: string } | null {
  const image = obj(node.image);
  const url = str(image?.url);
  const parent = str(node.__parentId);
  if (!url || !parent) return null;
  return isFlatImage({ url, alt: str(image?.altText) }) ? { product_shopify_id: parent, url } : null;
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
  const ship = obj(node.shippingAddress);
  const channel = classifyChannel(node);
  return {
    shopify_id: String(node.id),
    name: str(node.name),
    channel,
    location_shopify_id: str(obj(node.retailLocation)?.id),
    created_at: String(node.createdAt),
    cancelled_at: str(node.cancelledAt),
    ship_region_code: ship ? regionCode(str(ship.countryCodeV2) ?? str(ship.countryCode), str(ship.provinceCode)) : null,
    customer_ref: channel === "wholesale" ? null : str(obj(node.customer)?.id),
    ...contactOf(channel, node.email, node.phone, str(obj(obj(node.customer)?.defaultEmailAddress)?.emailAddress), str(obj(obj(node.customer)?.defaultPhoneNumber)?.phoneNumber)),
  };
}

/** The customer's own email and phone first, then the ones typed at checkout. Wholesale buyers are businesses: none. */
function contactOf(channel: OrderRow["channel"], orderEmail: unknown, orderPhone: unknown, customerEmail: string | null, customerPhone: string | null) {
  if (channel === "wholesale") return {};
  const email = customerEmail ?? str(orderEmail);
  const phone = customerPhone ?? str(orderPhone);
  return email || phone ? { contact: { email, phone } } : {};
}

const gid = (type: string, id: unknown) => {
  if (typeof id === "string" && id.startsWith("gid://")) return id;
  return typeof id === "number" || (typeof id === "string" && /^\d+$/.test(id)) ? `gid://shopify/${type}/${id}` : null;
};

/**
 * An orders/create webhook body (REST JSON) as Operator rows. Only the
 * shipping province and country are read, and only when the brand allows it,
 * plus the customer's id; no names, emails, phones or street addresses are kept.
 */
export function mapOrderWebhook(body: Json, options: { shippingRegion: boolean; contact?: boolean }): { order: OrderRow; lines: OrderLineRow[] } {
  const orderGid = str(body.admin_graphql_api_id) ?? gid("Order", body.id) ?? String(body.id);
  const locationGid = gid("Location", body.location_id);
  const channel: OrderRow["channel"] = obj(body.company)
    ? "wholesale"
    : locationGid || body.source_name === "pos"
      ? "pos"
      : typeof body.source_name === "string"
        ? "online"
        : "other";
  const ship = obj(body.shipping_address);
  const order: OrderRow = {
    shopify_id: orderGid,
    name: str(body.name),
    channel,
    location_shopify_id: locationGid,
    created_at: str(body.created_at) ?? new Date().toISOString(),
    cancelled_at: str(body.cancelled_at),
    ship_region_code: options.shippingRegion && ship ? regionCode(str(ship.country_code), str(ship.province_code)) : null,
    customer_ref: channel === "wholesale" ? null : gid("Customer", obj(body.customer)?.id),
    ...(options.contact ? contactOf(channel, body.email, body.phone, str(obj(body.customer)?.email), str(obj(body.customer)?.phone)) : {}),
  };
  const lines: OrderLineRow[] = [];
  for (const line of Array.isArray(body.line_items) ? (body.line_items as Json[]) : []) {
    const id = str(line.admin_graphql_api_id) ?? gid("LineItem", line.id);
    if (!id) continue;
    const quantity = num(line.quantity) ?? 0;
    const current = num(line.current_quantity) ?? quantity;
    const discounts = (Array.isArray(line.discount_allocations) ? (line.discount_allocations as Json[]) : []).reduce(
      (sum, d) => sum + (num(d.amount) ?? 0),
      0,
    );
    const total = (num(line.price) ?? 0) * quantity - discounts;
    lines.push({
      shopify_id: id,
      order_shopify_id: orderGid,
      variant_shopify_id: gid("ProductVariant", line.variant_id),
      quantity,
      net_quantity: current,
      net_amount: quantity > 0 ? Math.round((total * current * 100) / quantity) / 100 : 0,
    });
  }
  return { order, lines };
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
