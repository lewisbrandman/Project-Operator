import { audit } from "../audit";
import { query, queryOne, type Queryable } from "../db";
import { enqueueJob, type Job } from "../jobs";
import { activeShopForBrand } from "../shopify/tokens";
import { createTransferReadyToShip, type TransferInput } from "../shopify/transfers";

/**
 * The one way Operator changes anything outside itself. Each action is
 * recorded once under an idempotency key, executed by a job, retried safely
 * (Shopify gets the action's id as its idempotency key), and audited.
 */

export type ActionKind = "shopify.transfer.create";

export async function queueAction(
  action: {
    brandId: string;
    kind: ActionKind;
    idempotencyKey: string;
    subject: string;
    payload: Record<string, unknown>;
    createdBy: string | null;
  },
  db: Queryable,
) {
  const row = await queryOne<{ id: string }>(
    `insert into actions (brand_id, kind, idempotency_key, subject, payload, created_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (idempotency_key) do nothing
     returning id`,
    [action.brandId, action.kind, action.idempotencyKey, action.subject, JSON.stringify(action.payload), action.createdBy],
    db,
  );
  if (row) await enqueueJob("action.execute", { actionId: row.id }, { brandId: action.brandId }, db);
  return row?.id ?? null;
}

type ActionRow = {
  id: string;
  brand_id: string;
  kind: ActionKind;
  subject: string;
  payload: Record<string, unknown>;
  status: string;
};

/** Job "action.execute". */
export async function executeAction(job: Job) {
  const action = await queryOne<ActionRow>(
    `update actions set status = 'running', attempts = attempts + 1, updated_at = now()
      where id = $1 and status in ('pending', 'failed', 'running')
      returning id, brand_id, kind, subject, payload, status`,
    [String(job.payload.actionId)],
  );
  if (!action) return; // already finished

  try {
    const shop = await activeShopForBrand(action.brand_id);
    if (!shop) {
      await finish(action, "skipped", { note: "No Shopify store connected; recorded in Operator only." });
      return;
    }
    if (action.kind === "shopify.transfer.create") {
      const transfer = await createTransferReadyToShip(shop, action.payload.transfer as TransferInput, action.id);
      await finish(action, "succeeded", { transfer });
      return;
    }
    throw new Error(`Unknown action kind ${action.kind}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await query(`update actions set status = 'failed', error = $2, updated_at = now() where id = $1`, [action.id, message]);
    await audit({ brandId: action.brand_id, actor: "system", action: `${action.kind}.failed`, subject: action.subject, details: { error: message } });
    await settleRun(action.subject);
    throw error; // let the job retry with backoff
  }
}

async function finish(action: ActionRow, status: "succeeded" | "skipped", result: Record<string, unknown>) {
  await query(`update actions set status = $2, result = $3, error = null, updated_at = now() where id = $1`, [
    action.id,
    status,
    JSON.stringify(result),
  ]);
  await audit({ brandId: action.brand_id, actor: "system", action: `${action.kind}.${status}`, subject: action.subject, details: result });
  await settleRun(action.subject);
}

/** Once every transfer of a run has finished, mark the run sent (or partly sent). */
async function settleRun(subject: string) {
  const runId = subject.startsWith("allocation_run:") ? subject.slice("allocation_run:".length) : null;
  if (!runId) return;
  const counts = await queryOne<{ open: number; failed: number; done: number }>(
    `select count(*) filter (where status in ('pending', 'running'))::int as open,
            count(*) filter (where status = 'failed')::int as failed,
            count(*) filter (where status in ('succeeded', 'skipped'))::int as done
       from actions where subject = $1`,
    [subject],
  );
  if (!counts || counts.open > 0) return;
  const status = counts.failed === 0 ? "sent" : counts.done > 0 ? "partially_sent" : "failed";
  await query(`update allocation_runs set status = $2 where id = $1 and status in ('approved', 'partially_sent', 'failed')`, [
    runId,
    status,
  ]);
}
