import { adminGraphql, assertNoUserErrors } from "./client";
import type { ShopRecord } from "./tokens";

const CREATE_READY_TO_SHIP = `
  mutation inventoryTransferCreateAsReadyToShip($input: InventoryTransferCreateAsReadyToShipInput!, $idempotencyKey: String!) {
    inventoryTransferCreateAsReadyToShip(input: $input) @idempotent(key: $idempotencyKey) {
      inventoryTransfer { id name status }
      userErrors { field message }
    }
  }`;

export type TransferInput = {
  originLocationId: string;
  destinationLocationId: string;
  lineItems: { inventoryItemId: string; quantity: number }[];
  referenceName?: string;
  note?: string;
  tags?: string[];
};

/**
 * Creates a transfer that is ready to ship, so the warehouse can pick it and
 * the store can receive it in Shopify POS. The idempotency key makes retries
 * safe: the same key never creates a second transfer.
 */
export async function createTransferReadyToShip(shop: ShopRecord, input: TransferInput, idempotencyKey: string) {
  const data = await adminGraphql<{
    inventoryTransferCreateAsReadyToShip: {
      inventoryTransfer: { id: string; name: string; status: string } | null;
      userErrors: { field: string[] | null; message: string }[];
    };
  }>(shop, CREATE_READY_TO_SHIP, { input, idempotencyKey });
  assertNoUserErrors(data.inventoryTransferCreateAsReadyToShip, "Creating transfer");
  return data.inventoryTransferCreateAsReadyToShip.inventoryTransfer!;
}
