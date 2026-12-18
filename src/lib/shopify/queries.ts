/** Bulk queries. Each may hold at most five connections, nested at most two deep. */

export const BULK_PRODUCTS = `{
  products {
    edges { node {
      id title handle productType vendor status tags createdAt
      featuredMedia { preview { image { url } } }
      media { edges { node { id ... on MediaImage { image { url altText } } } } }
      variants { edges { node {
        id sku title price
        selectedOptions { name value }
        inventoryItem { id unitCost { amount } }
      } } }
    } }
  }
}`;

export const BULK_INVENTORY = `{
  inventoryItems {
    edges { node {
      id
      variant { id }
      inventoryLevels { edges { node {
        id
        location { id }
        quantities(names: ["available", "on_hand", "committed", "incoming"]) { name quantity }
      } } }
    } }
  }
}`;

/** Orders created or updated since a timestamp (ISO 8601). */
export function bulkOrdersSince(since: Date, options: { shippingRegion?: boolean } = {}): string {
  const iso = since.toISOString();
  // Province and country only, and only when the brand has allowed address access.
  const ship = options.shippingRegion ? "\n      shippingAddress { provinceCode countryCodeV2 }" : "";
  return `{
  orders(query: "updated_at:>='${iso}'") {
    edges { node {
      id name createdAt cancelledAt sourceName
      retailLocation { id }
      customer { id }
      purchasingEntity { __typename }${ship}
      lineItems { edges { node {
        id quantity currentQuantity
        variant { id }
        discountedTotalSet { shopMoney { amount } }
      } } }
    } }
  }
}`;
}

export const LOCATIONS = `
  query locations($after: String) {
    locations(first: 100, after: $after, includeInactive: true) {
      nodes { id name isActive fulfillsOnlineOrders address { city provinceCode countryCode } }
      pageInfo { hasNextPage endCursor }
    }
  }`;
