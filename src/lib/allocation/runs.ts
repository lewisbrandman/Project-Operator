import { audit } from "../audit";
import { query, queryOne, withTransaction, type Queryable } from "../db";
import { queueAction } from "../writer/actions";
import { planFirstAllocation } from "./firstAllocation";
import {
  loadPolicy,
  loadReserved,
  loadSizeCurveRows,
  loadSnapshots,
  loadStorePositions,
  loadStoreSales,
  loadStores,
  loadVariants,
  loadWarehouseSupply,
  refreshGrades,
} from "./load";
import { planReplenishment } from "./replenish";
import { SizeCurves } from "./sizeCurves";
import type { PlannedLine, PlanSummary } from "./types";

/** Shopify takes a transfer of any size, but smaller transfers are easier to pick and receive. */
const MAX_TRANSFER_LINES = 250;

async function persistRun(
  brandId: string,
  userId: string | null,
  kind: "replenishment" | "first_allocation",
  plan: { lines: PlannedLine[]; summary: PlanSummary },
  params: Record<string, unknown>,
): Promise<string> {
  return withTransaction(async (client) => {
    const run = await queryOne<{ id: string }>(
      `insert into allocation_runs (brand_id, kind, created_by, params, summary) values ($1, $2, $3, $4, $5) returning id`,
      [brandId, kind, userId, JSON.stringify(params), JSON.stringify(plan.summary)],
      client,
    );
    const runId = run!.id;
    for (let i = 0; i < plan.lines.length; i += 1000) {
      const chunk = plan.lines.slice(i, i + 1000).map((l) => ({
        variant_id: l.variantId,
        from_location_id: l.fromLocationId,
        to_location_id: l.toLocationId,
        proposed_qty: l.qty,
        reason: l.reason,
        flags: l.flags,
        metrics: l.metrics,
      }));
      await query(
        `insert into allocation_lines (run_id, brand_id, variant_id, from_location_id, to_location_id, proposed_qty, reason, flags, metrics)
         select $1, $2, r.variant_id, r.from_location_id, r.to_location_id, r.proposed_qty, r.reason,
                coalesce(array(select jsonb_array_elements_text(r.flags)), '{}'), r.metrics
           from jsonb_to_recordset($3::jsonb) as r(variant_id uuid, from_location_id uuid, to_location_id uuid,
                proposed_qty int, reason text, flags jsonb, metrics jsonb)`,
        [runId, brandId, JSON.stringify(chunk)],
        client,
      );
    }
    await audit(
      { brandId, actor: userId ?? "system", action: `allocation.${kind}.created`, subject: `allocation_run:${runId}`, details: { ...plan.summary } },
      client,
    );
    return runId;
  });
}

export async function createReplenishmentRun(brandId: string, userId: string | null): Promise<string> {
  const policy = await loadPolicy(brandId);
  await refreshGrades(brandId, policy);
  const [stores, variants, sales, snapshots, positions, supply, reserved, curveRows] = await Promise.all([
    loadStores(brandId),
    loadVariants(brandId),
    loadStoreSales(brandId, policy.demand.lookbackWeeks),
    loadSnapshots(brandId, policy.demand.lookbackWeeks),
    loadStorePositions(brandId),
    loadWarehouseSupply(brandId),
    loadReserved(brandId, policy),
    loadSizeCurveRows(brandId, policy.sizeCurve.lookbackWeeks),
  ]);
  const plan = planReplenishment({
    stores,
    variants,
    sales,
    stock: snapshots.stock,
    haveSnapshots: snapshots.haveSnapshots,
    positions,
    supply,
    reserved,
    curves: new SizeCurves(curveRows, policy.sizeCurve.priorUnits),
    policy,
  });
  return persistRun(brandId, userId, "replenishment", plan, { policy, haveSnapshots: snapshots.haveSnapshots });
}

/** New options: warehouse stock, and no store has ever held, been sent or sold them. */
export async function createFirstAllocationRun(brandId: string, userId: string | null): Promise<string> {
  const policy = await loadPolicy(brandId);
  await refreshGrades(brandId, policy);
  const newVariantIds = new Set(
    (
      await query<{ id: string }>(
        `with options as (
           select v.product_id, coalesce(v.color, '') as color from variants v where v.brand_id = $1
         ), seen as (
           select distinct v.product_id, coalesce(v.color, '') as color
             from variants v
             join inventory_levels il on il.variant_id = v.id
             join locations l on l.id = il.location_id and l.kind = 'store'
            where v.brand_id = $1 and (il.on_hand > 0 or il.incoming > 0)
           union
           select distinct v.product_id, coalesce(v.color, '')
             from variants v
             join order_lines ol on ol.variant_id = v.id
             join orders o on o.id = ol.order_id
             join locations l on l.id = o.location_id and l.kind = 'store'
            where v.brand_id = $1
           union
           select distinct v.product_id, coalesce(v.color, '')
             from allocation_lines al join variants v on v.id = al.variant_id
             join allocation_runs ar on ar.id = al.run_id
            where al.brand_id = $1 and ar.status in ('approved', 'sent', 'partially_sent') and al.status = 'approved'
         )
         select v.id from variants v
          where v.brand_id = $1
            and (v.product_id, coalesce(v.color, '')) not in (select product_id, color from seen)
            and exists (select 1 from inventory_levels il join locations l on l.id = il.location_id
                         where il.variant_id = v.id and l.kind = 'warehouse' and il.available > 0)`,
        [brandId],
      )
    ).map((r) => r.id),
  );
  const [stores, allVariants, supply, curveRows] = await Promise.all([
    loadStores(brandId),
    loadVariants(brandId),
    loadWarehouseSupply(brandId),
    loadSizeCurveRows(brandId, policy.sizeCurve.lookbackWeeks),
  ]);
  // Every size of a new option comes along, so the size split sees the full run of sizes.
  const newOptions = new Set(allVariants.filter((v) => newVariantIds.has(v.id)).map((v) => v.optionKey));
  const variants = allVariants.filter((v) => newOptions.has(v.optionKey));
  const plan = planFirstAllocation({
    stores,
    variants,
    supply: supply.filter((s) => newVariantIds.has(s.variantId)),
    curves: new SizeCurves(curveRows, policy.sizeCurve.priorUnits),
    policy,
  });
  return persistRun(brandId, userId, "first_allocation", plan, { policy, options: newOptions.size });
}

export async function updateLine(
  brandId: string,
  userId: string,
  lineId: string,
  change: { approvedQty: number; editReason: string | null },
) {
  const qty = Math.max(0, Math.floor(change.approvedQty));
  const line = await queryOne<{ run_id: string; proposed_qty: number }>(
    `update allocation_lines al set approved_qty = $3, status = case when $3 = 0 then 'rejected' else 'approved' end,
            edit_reason = $4, updated_by = $5, updated_at = now()
       from allocation_runs ar
      where al.id = $2 and al.brand_id = $1 and ar.id = al.run_id and ar.status = 'in_review'
      returning al.run_id, al.proposed_qty`,
    [brandId, lineId, qty, change.editReason, userId],
  );
  if (!line) throw new Error("Line not found, or its run is no longer in review");
  if (qty !== line.proposed_qty) {
    await audit({
      brandId,
      actor: userId,
      action: "allocation.line.edited",
      subject: `allocation_run:${line.run_id}`,
      details: { lineId, from: line.proposed_qty, to: qty, reason: change.editReason },
    });
  }
}

/**
 * Approves a run: untouched lines are approved as proposed, then approved
 * lines become one Shopify transfer per warehouse and store, queued through
 * the action writer in the same transaction.
 */
export async function approveRun(brandId: string, userId: string, runId: string) {
  return withTransaction(async (client) => {
    const run = await queryOne<{ id: string; kind: string; created_at: Date }>(
      `update allocation_runs set status = 'approved', approved_at = now()
        where id = $1 and brand_id = $2 and status = 'in_review' returning id, kind, created_at`,
      [runId, brandId],
      client,
    );
    if (!run) throw new Error("Run not found or already decided");
    await query(
      `update allocation_lines set status = 'approved', approved_qty = proposed_qty, updated_by = $2, updated_at = now()
        where run_id = $1 and status = 'proposed'`,
      [runId, userId],
      client,
    );
    const lines = await query<{
      from_id: string;
      to_id: string;
      from_gid: string | null;
      to_gid: string | null;
      to_name: string;
      inventory_item_id: string | null;
      qty: number;
    }>(
      `select al.from_location_id as from_id, al.to_location_id as to_id, lf.shopify_id as from_gid, lt.shopify_id as to_gid,
              lt.name as to_name, v.inventory_item_id, al.approved_qty as qty
         from allocation_lines al
         join locations lf on lf.id = al.from_location_id
         join locations lt on lt.id = al.to_location_id
         join variants v on v.id = al.variant_id
        where al.run_id = $1 and al.status = 'approved' and al.approved_qty > 0
        order by lt.name, v.sku`,
      [runId],
      client,
    );
    const groups = new Map<string, typeof lines>();
    for (const line of lines) {
      const k = `${line.from_id}:${line.to_id}`;
      let list = groups.get(k);
      if (!list) groups.set(k, (list = []));
      list.push(line);
    }
    const date = run.created_at.toISOString().slice(0, 10);
    let transfers = 0;
    for (const [pair, group] of groups) {
      for (let i = 0; i < group.length; i += MAX_TRANSFER_LINES) {
        const chunk = group.slice(i, i + MAX_TRANSFER_LINES);
        const first = chunk[0]!;
        const part = group.length > MAX_TRANSFER_LINES ? ` (${i / MAX_TRANSFER_LINES + 1})` : "";
        await queueAction(
          {
            brandId,
            kind: "shopify.transfer.create",
            idempotencyKey: `allocation_run:${runId}:${pair}:${i / MAX_TRANSFER_LINES}`,
            subject: `allocation_run:${runId}`,
            createdBy: userId,
            payload: {
              transfer: {
                originLocationId: first.from_gid,
                destinationLocationId: first.to_gid,
                lineItems: chunk.map((l) => ({ inventoryItemId: l.inventory_item_id, quantity: l.qty })),
                referenceName: `Operator ${run.kind === "replenishment" ? "replenishment" : "first allocation"} ${date} ${first.to_name}${part}`,
                tags: ["operator", run.kind],
              },
            },
          },
          client,
        );
        transfers += 1;
      }
    }
    await audit(
      { brandId, actor: userId, action: "allocation.run.approved", subject: `allocation_run:${runId}`, details: { lines: lines.length, transfers } },
      client,
    );
    if (transfers === 0) await query(`update allocation_runs set status = 'sent' where id = $1`, [runId], client);
    return { transfers, lines: lines.length };
  });
}

export async function discardRun(brandId: string, userId: string, runId: string, db?: Queryable) {
  const run = await queryOne(
    `update allocation_runs set status = 'discarded' where id = $1 and brand_id = $2 and status = 'in_review' returning id`,
    [runId, brandId],
    db,
  );
  if (!run) throw new Error("Run not found or already decided");
  await audit({ brandId, actor: userId, action: "allocation.run.discarded", subject: `allocation_run:${runId}` }, db);
}
