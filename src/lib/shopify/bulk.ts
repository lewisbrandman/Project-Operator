import { query } from "../db";
import { adminGraphql, assertNoUserErrors } from "./client";
import type { ShopRecord } from "./tokens";

export type BulkKind = "products" | "inventory" | "orders";

export type BulkStatus = {
  id: string;
  status: "CREATED" | "RUNNING" | "COMPLETED" | "CANCELING" | "CANCELED" | "FAILED" | "EXPIRED";
  errorCode: string | null;
  objectCount: string | null;
  url: string | null;
  partialDataUrl: string | null;
  completedAt: string | null;
};

const RUN = `
  mutation bulkOperationRunQuery($query: String!) {
    bulkOperationRunQuery(query: $query) {
      bulkOperation { id status }
      userErrors { field message }
    }
  }`;

const STATUS = `
  query bulkOperation($id: ID!) {
    bulkOperation(id: $id) { id status errorCode objectCount url partialDataUrl completedAt }
  }`;

export async function startBulkQuery(shop: ShopRecord, kind: BulkKind, bulkQuery: string): Promise<string> {
  const data = await adminGraphql<{
    bulkOperationRunQuery: { bulkOperation: { id: string; status: string } | null; userErrors: { field: string[] | null; message: string }[] };
  }>(shop, RUN, { query: bulkQuery });
  assertNoUserErrors(data.bulkOperationRunQuery, `Starting ${kind} bulk query`);
  const op = data.bulkOperationRunQuery.bulkOperation!;
  await query(`insert into bulk_operations (id, brand_id, kind, status) values ($1, $2, $3, $4) on conflict (id) do nothing`, [
    op.id,
    shop.brandId,
    kind,
    op.status,
  ]);
  return op.id;
}

export async function fetchBulkStatus(shop: ShopRecord, id: string): Promise<BulkStatus> {
  const data = await adminGraphql<{ bulkOperation: BulkStatus | null }>(shop, STATUS, { id });
  if (!data.bulkOperation) throw new Error(`Bulk operation ${id} not found`);
  return data.bulkOperation;
}

/** Streams a JSONL result file line by line without holding it all in memory. */
export async function* streamJsonl(url: string): AsyncGenerator<Record<string, unknown>> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Downloading bulk results failed: HTTP ${response.status}`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line) as Record<string, unknown>;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield JSON.parse(buffer.trim()) as Record<string, unknown>;
}
