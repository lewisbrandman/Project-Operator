import { query, queryOne, withTransaction, type Queryable } from "../db";
import { audit } from "../audit";
import { splitByShares } from "../allocation/rounding";
import { NEXT_STATUS, OPEN_STATUSES, poNumber, type PoStatus } from "./logic";

export type SupplierRow = {
  id: string;
  name: string;
  kind: string;
  status: string;
  country: string | null;
  city: string | null;
  leadTimeDays: number;
  depositPct: number;
  balanceDays: number;
  currency: string;
  incoterm: string | null;
  moqUnits: number | null;
  contactName: string | null;
  contactEmail: string | null;
  notes: string | null;
  website: string | null;
  directoryId: string | null;
  styles: number;
  openPos: number;
  openUnits: number;
  openValue: number;
  latePos: number;
  receivedPos: number;
  onTimePos: number;
  actualLeadDays: number | null;
  units4w: number;
  sales4w: number;
  margin4w: number | null;
  stockUnits: number;
  sellThrough4w: number | null;
};

const OPEN = `('placed', 'in_production', 'shipped')`;

/** Every supplier with its live numbers: open orders, delivery record, and how its styles sell. */
export async function supplierList(brandId: string, options: { id?: string } = {}, db?: Queryable): Promise<SupplierRow[]> {
  const rows = await query<Record<string, unknown>>(
    `with po as (
       select p.supplier_id,
              count(*) filter (where p.status in ${OPEN})::int as open_pos,
              coalesce(sum(l.units) filter (where p.status in ${OPEN}), 0)::int as open_units,
              coalesce(sum(l.value) filter (where p.status in ${OPEN}), 0)::float8 as open_value,
              count(*) filter (where p.status in ${OPEN} and p.expected_at < current_date)::int as late_pos,
              count(*) filter (where p.status = 'received' and p.received_at > current_date - 365)::int as received_pos,
              count(*) filter (where p.status = 'received' and p.received_at > current_date - 365
                                 and p.received_at <= p.expected_at + 3)::int as on_time_pos,
              avg(p.received_at - p.placed_at) filter (where p.status = 'received' and p.received_at > current_date - 365)::float8 as actual_lead
         from purchase_orders p
         left join (select po_id, sum(quantity) as units, sum(quantity * unit_cost) as value from purchase_order_lines group by po_id) l
                on l.po_id = p.id
        where p.brand_id = $1
        group by p.supplier_id),
     styles as (
       select pr.supplier_id, count(distinct pr.id)::int as styles,
              coalesce(sum(s.units), 0)::int as units4w, coalesce(sum(s.sales), 0)::float8 as sales4w,
              coalesce(sum(s.cogs), 0)::float8 as cogs4w, coalesce(sum(st.units), 0)::int as stock_units
         from products pr
         join variants v on v.product_id = pr.id
         left join (select ol.variant_id, sum(ol.net_quantity) as units, sum(ol.net_amount) as sales,
                           sum(ol.net_quantity * coalesce(v2.unit_cost, 0)) as cogs
                      from order_lines ol join orders o on o.id = ol.order_id join variants v2 on v2.id = ol.variant_id
                     where o.brand_id = $1 and o.cancelled_at is null and o.created_at > now() - interval '28 days'
                     group by ol.variant_id) s on s.variant_id = v.id
         left join (select variant_id, sum(greatest(available, 0)) as units from inventory_levels where brand_id = $1 group by variant_id) st
                on st.variant_id = v.id
        where pr.brand_id = $1 and pr.supplier_id is not null
        group by pr.supplier_id)
     select s.*, coalesce(st.styles, 0) as styles, coalesce(po.open_pos, 0) as open_pos, coalesce(po.open_units, 0) as open_units,
            coalesce(po.open_value, 0) as open_value, coalesce(po.late_pos, 0) as late_pos,
            coalesce(po.received_pos, 0) as received_pos, coalesce(po.on_time_pos, 0) as on_time_pos, po.actual_lead,
            coalesce(st.units4w, 0) as units4w, coalesce(st.sales4w, 0) as sales4w, coalesce(st.cogs4w, 0) as cogs4w,
            coalesce(st.stock_units, 0) as stock_units
       from suppliers s
       left join po on po.supplier_id = s.id
       left join styles st on st.supplier_id = s.id
      where s.brand_id = $1 and ($2::uuid is null or s.id = $2::uuid)
      order by case s.status when 'active' then 0 when 'onboarding' then 1 else 2 end, coalesce(st.sales4w, 0) desc, s.name`,
    [brandId, options.id ?? null],
    db,
  );
  return rows.map((r) => {
    const sales = Number(r.sales4w);
    const units = Number(r.units4w);
    const stock = Number(r.stock_units);
    return {
      id: String(r.id),
      name: String(r.name),
      kind: String(r.kind),
      status: String(r.status),
      country: (r.country as string) ?? null,
      city: (r.city as string) ?? null,
      leadTimeDays: Number(r.lead_time_days),
      depositPct: Number(r.deposit_pct),
      balanceDays: Number(r.balance_days),
      currency: String(r.currency),
      incoterm: (r.incoterm as string) ?? null,
      moqUnits: r.moq_units === null ? null : Number(r.moq_units),
      contactName: (r.contact_name as string) ?? null,
      contactEmail: (r.contact_email as string) ?? null,
      notes: (r.notes as string) ?? null,
      website: (r.website as string) ?? null,
      directoryId: (r.directory_id as string) ?? null,
      styles: Number(r.styles),
      openPos: Number(r.open_pos),
      openUnits: Number(r.open_units),
      openValue: Number(r.open_value),
      latePos: Number(r.late_pos),
      receivedPos: Number(r.received_pos),
      onTimePos: Number(r.on_time_pos),
      actualLeadDays: r.actual_lead === null ? null : Math.round(Number(r.actual_lead)),
      units4w: units,
      sales4w: sales,
      margin4w: sales > 0 ? (sales - Number(r.cogs4w)) / sales : null,
      stockUnits: stock,
      sellThrough4w: units + stock > 0 ? units / (units + stock) : null,
    };
  });
}

export type PoRow = {
  id: string;
  number: string;
  supplierId: string;
  supplier: string;
  status: PoStatus;
  season: string | null;
  placedAt: Date | null;
  exFactoryDate: Date | null;
  expectedAt: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
  units: number;
  receivedUnits: number;
  value: number;
  styles: string;
  depositPct: number;
  balanceDays: number;
};

export async function purchaseOrders(brandId: string, options: { supplierId?: string; open?: boolean } = {}, db?: Queryable): Promise<PoRow[]> {
  const rows = await query<Record<string, unknown>>(
    `select p.id, p.number, p.supplier_id, s.name as supplier, p.status, p.season, p.placed_at, p.ex_factory_date, p.expected_at,
            p.shipped_at, p.received_at, s.deposit_pct, s.balance_days,
            coalesce(sum(l.quantity), 0)::int as units, coalesce(sum(l.received_qty), 0)::int as received_units,
            coalesce(sum(l.quantity * l.unit_cost), 0)::float8 as value,
            string_agg(distinct pr.title || coalesce(' · ' || v.color, ''), ', ') as styles
       from purchase_orders p
       join suppliers s on s.id = p.supplier_id
       left join purchase_order_lines l on l.po_id = p.id
       left join variants v on v.id = l.variant_id
       left join products pr on pr.id = v.product_id
      where p.brand_id = $1 and ($2::uuid is null or p.supplier_id = $2::uuid)
        and (not $3::boolean or p.status in ${OPEN})
      group by p.id, s.name, s.deposit_pct, s.balance_days
      order by case when p.status in ${OPEN} then 0 when p.status = 'draft' then 1 else 2 end, p.expected_at nulls last, p.number`,
    [brandId, options.supplierId ?? null, options.open ?? false],
    db,
  );
  return rows.map((r) => ({
    id: String(r.id),
    number: String(r.number),
    supplierId: String(r.supplier_id),
    supplier: String(r.supplier),
    status: r.status as PoStatus,
    season: (r.season as string) ?? null,
    placedAt: (r.placed_at as Date) ?? null,
    exFactoryDate: (r.ex_factory_date as Date) ?? null,
    expectedAt: (r.expected_at as Date) ?? null,
    shippedAt: (r.shipped_at as Date) ?? null,
    receivedAt: (r.received_at as Date) ?? null,
    units: Number(r.units),
    receivedUnits: Number(r.received_units),
    value: Number(r.value),
    styles: String(r.styles ?? ""),
    depositPct: Number(r.deposit_pct),
    balanceDays: Number(r.balance_days),
  }));
}

export type SupplierStyle = {
  productId: string;
  title: string;
  imageUrl: string | null;
  category: string | null;
  colours: string;
  units4w: number;
  stockUnits: number;
  onOrder: number;
  coverWeeks: number | null;
  margin4w: number | null;
};

export async function supplierStyles(brandId: string, supplierId: string, db?: Queryable): Promise<SupplierStyle[]> {
  const rows = await query<{ id: string; title: string; image_url: string | null; category: string | null; colours: string; units4w: number; sales4w: number; cogs4w: number; stock: number; on_order: number }>(
    `select pr.id, pr.title, pr.image_url, pr.category, string_agg(distinct coalesce(v.color, 'One colour'), ', ') as colours,
            coalesce(sum(s.units), 0)::int as units4w, coalesce(sum(s.sales), 0)::float8 as sales4w,
            coalesce(sum(s.units * coalesce(v.unit_cost, 0)), 0)::float8 as cogs4w,
            coalesce(sum(st.units), 0)::int as stock, coalesce(sum(oo.units), 0)::int as on_order
       from products pr
       join variants v on v.product_id = pr.id
       left join (select ol.variant_id, sum(ol.net_quantity) as units, sum(ol.net_amount) as sales
                    from order_lines ol join orders o on o.id = ol.order_id
                   where o.brand_id = $1 and o.cancelled_at is null and o.created_at > now() - interval '28 days'
                   group by ol.variant_id) s on s.variant_id = v.id
       left join (select variant_id, sum(greatest(available, 0)) as units from inventory_levels where brand_id = $1 group by variant_id) st
              on st.variant_id = v.id
       left join (select l.variant_id, sum(l.quantity - l.received_qty) as units
                    from purchase_order_lines l join purchase_orders p on p.id = l.po_id
                   where p.brand_id = $1 and p.status in ${OPEN} group by l.variant_id) oo on oo.variant_id = v.id
      where pr.brand_id = $1 and pr.supplier_id = $2
      group by pr.id
      order by sales4w desc, pr.title`,
    [brandId, supplierId],
    db,
  );
  return rows.map((r) => ({
    productId: r.id,
    title: r.title,
    imageUrl: r.image_url,
    category: r.category,
    colours: r.colours,
    units4w: r.units4w,
    stockUnits: r.stock,
    onOrder: r.on_order,
    coverWeeks: r.units4w > 0 ? r.stock / (r.units4w / 4) : null,
    margin4w: r.sales4w > 0 ? (r.sales4w - r.cogs4w) / r.sales4w : null,
  }));
}

/** The supplier's story: orders placed, moved, shipped and received, and edits to its record. */
export async function supplierActivity(brandId: string, supplierId: string, limit = 20, db?: Queryable) {
  return query<{ at: Date; action: string; details: Record<string, unknown>; actor: string; who: string | null }>(
    `select a.at, a.action, a.details, a.actor, u.name as who
       from audit_log a
       left join users u on u.id::text = a.actor
      where a.brand_id = $1
        and (a.subject = 'supplier:' || $2
             or a.subject in (select 'po:' || id from purchase_orders where supplier_id = $2::uuid))
      order by a.at desc
      limit $3`,
    [brandId, supplierId, limit],
    db,
  );
}

/**
 * Places an order for one style and colour. The units are split across sizes
 * by the last 26 weeks of sales, or evenly for a style that hasn't sold.
 */
export async function createPurchaseOrder(
  brandId: string,
  userId: string,
  input: { supplierId: string; productId: string; color: string; units: number; unitCost: number | null; expectedAt: string; status: "draft" | "placed" },
) {
  return withTransaction(async (tx) => {
    const supplier = await queryOne<{ id: string; lead_time_days: number }>(
      `select id, lead_time_days from suppliers where id = $1 and brand_id = $2`,
      [input.supplierId, brandId],
      tx,
    );
    if (!supplier) throw new Error("Supplier not found");
    const variants = await query<{ id: string; size: string; unit_cost: string | null; sold: number }>(
      `select v.id, v.size, v.unit_cost::text,
              coalesce((select sum(ol.net_quantity) from order_lines ol join orders o on o.id = ol.order_id
                         where ol.variant_id = v.id and o.created_at > now() - interval '26 weeks' and o.cancelled_at is null), 0)::int as sold
         from variants v join products p on p.id = v.product_id
        where p.id = $1 and p.brand_id = $2 and coalesce(v.color, '') = $3
        order by v.id`,
      [input.productId, brandId, input.color],
      tx,
    );
    if (!variants.length) throw new Error("No sizes found for that style and colour");
    const split = splitByShares(input.units, variants.map((v) => v.sold));
    // Postgres advisory lock keeps two people from taking the same number.
    await tx.query(`select pg_advisory_xact_lock(hashtext($1))`, [`po-number:${brandId}`]);
    const year = new Date().getUTCFullYear();
    const seq = await queryOne<{ n: number }>(
      `select count(*)::int + 1 as n from purchase_orders where brand_id = $1 and number like $2`,
      [brandId, `PO-${String(year).slice(-2)}-%`],
      tx,
    );
    const po = await queryOne<{ id: string; number: string }>(
      `insert into purchase_orders (brand_id, supplier_id, number, status, placed_at, expected_at, ex_factory_date, created_by)
       values ($1, $2, $3, $4, case when $4 = 'placed' then current_date end, $5::date, $5::date - 21, $6)
       returning id, number`,
      [brandId, supplier.id, poNumber(year, seq!.n), input.status, input.expectedAt, userId],
      tx,
    );
    const lines = variants
      .map((v, i) => ({ variant_id: v.id, quantity: split[i]!, unit_cost: input.unitCost ?? Number(v.unit_cost ?? 0) }))
      .filter((l) => l.quantity > 0);
    await query(
      `insert into purchase_order_lines (brand_id, po_id, variant_id, quantity, unit_cost)
       select $1, $2, r.variant_id, r.quantity, r.unit_cost
         from jsonb_to_recordset($3::jsonb) as r(variant_id uuid, quantity int, unit_cost numeric)`,
      [brandId, po!.id, JSON.stringify(lines)],
      tx,
    );
    await query(`update products set supplier_id = $1 where id = $2 and brand_id = $3 and supplier_id is null`, [supplier.id, input.productId, brandId], tx);
    await audit(
      { brandId, actor: userId, action: `po.${input.status === "draft" ? "drafted" : "placed"}`, subject: `po:${po!.id}`, details: { number: po!.number, units: input.units, expectedAt: input.expectedAt } },
      tx,
    );
    return po!;
  });
}

/** Moves an order one step on: placed, in production, shipped, received. */
export async function advancePurchaseOrder(brandId: string, userId: string, poId: string) {
  return withTransaction(async (tx) => {
    const po = await queryOne<{ number: string; status: PoStatus }>(
      `select number, status from purchase_orders where id = $1 and brand_id = $2 for update`,
      [poId, brandId],
      tx,
    );
    if (!po) throw new Error("Order not found");
    const next = NEXT_STATUS[po.status];
    if (!next) throw new Error(`Order ${po.number} is ${po.status}`);
    await query(
      `update purchase_orders set status = $3, updated_at = now(),
              placed_at = case when $3 = 'placed' then coalesce(placed_at, current_date) else placed_at end,
              shipped_at = case when $3 = 'shipped' then current_date else shipped_at end,
              received_at = case when $3 = 'received' then current_date else received_at end
        where id = $1 and brand_id = $2`,
      [poId, brandId, next],
      tx,
    );
    if (next === "received") await query(`update purchase_order_lines set received_qty = quantity where po_id = $1`, [poId], tx);
    await audit({ brandId, actor: userId, action: `po.${next}`, subject: `po:${poId}`, details: { number: po.number } }, tx);
    return next;
  });
}

/** A new due date, kept in the supplier's record so lateness is never lost. */
export async function moveExpectedDate(brandId: string, userId: string, poId: string, expectedAt: string, reason: string | null) {
  const row = await queryOne<{ number: string; old: Date | null }>(
    `update purchase_orders p set expected_at = $3::date, updated_at = now()
       from (select expected_at from purchase_orders where id = $1 and brand_id = $2) old
      where p.id = $1 and p.brand_id = $2
      returning p.number, old.expected_at as old`,
    [poId, brandId, expectedAt],
  );
  if (!row) throw new Error("Order not found");
  await audit({
    brandId,
    actor: userId,
    action: "po.expected.moved",
    subject: `po:${poId}`,
    details: { number: row.number, from: row.old?.toISOString().slice(0, 10) ?? null, to: expectedAt, reason },
  });
}

const SUPPLIER_COLUMNS = [
  "name", "kind", "status", "country", "city", "contact_name", "contact_email",
  "lead_time_days", "deposit_pct", "balance_days", "currency", "incoterm", "moq_units", "notes", "website", "directory_id",
] as const;
const SUPPLIER_DEFAULTS: Partial<Record<(typeof SUPPLIER_COLUMNS)[number], unknown>> = {
  kind: "factory", status: "active", lead_time_days: 90, deposit_pct: 30, balance_days: 30, currency: "USD",
};

/** Creates a supplier, or updates the fields given (null leaves a field as it is). */
export async function upsertSupplier(brandId: string, userId: string, id: string | null, fields: Record<string, unknown>) {
  const values = SUPPLIER_COLUMNS.map((c) => fields[c] ?? (id ? null : (SUPPLIER_DEFAULTS[c] ?? null)));
  const row = id
    ? await queryOne<{ id: string }>(
        `update suppliers set ${SUPPLIER_COLUMNS.map((c, i) => `${c} = coalesce($${i + 3}, ${c})`).join(", ")}, updated_at = now()
          where id = $1 and brand_id = $2 returning id`,
        [id, brandId, ...values],
      )
    : await queryOne<{ id: string }>(
        `insert into suppliers (brand_id, ${SUPPLIER_COLUMNS.join(", ")})
         values ($1, ${SUPPLIER_COLUMNS.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
        [brandId, ...values],
      );
  if (!row) throw new Error("Supplier not found");
  await audit({ brandId, actor: userId, action: id ? "supplier.updated" : "supplier.created", subject: `supplier:${row.id}`, details: { name: fields.name ?? null } });
  return row.id;
}

export { OPEN_STATUSES };
