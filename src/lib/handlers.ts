import type { JobHandler } from "./jobs";
import { createReplenishmentRun } from "./allocation/runs";
import { handleWebhook, pollBulkOperation, runNightly, runSync } from "./shopify/sync";
import { snapshotInventory } from "./shopify/ingest";
import { refreshCustomerValues } from "./marketing/customers";
import { executeAction } from "./writer/actions";

/** Every background job kind and the function that runs it. */
export const jobHandlers: Record<string, JobHandler> = {
  "shopify.sync": runSync,
  "shopify.bulk.poll": pollBulkOperation,
  "shopify.webhook": handleWebhook,
  "action.execute": executeAction,
  nightly: async () => runNightly(),
  "inventory.snapshot": async (job) => void (await snapshotInventory(String(job.brand_id))),
  "marketing.refresh": async (job) => void (await refreshCustomerValues(String(job.brand_id))),
  "allocation.replenishment.create": async (job) => void (await createReplenishmentRun(String(job.brand_id), null)),
};
