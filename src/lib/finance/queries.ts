import { query, type Queryable } from "../db";
import { paymentsFor, type Payment, type PoStatus } from "../suppliers/logic";
import { DEFAULT_FINANCE_POLICY, type FinancePolicy, type OtbInput } from "./otb";

export async function loadFinancePolicy(brandId: string, db?: Queryable): Promise<FinancePolicy> {
  const rows = await query<{ settings: Partial<FinancePolicy> }>(`select settings from finance_policies where brand_id = $1`, [brandId], db);
  return { ...DEFAULT_FINANCE_POLICY, ...(rows[0]?.settings ?? {}) };
}

export async function saveFinancePolicy(brandId: string, policy: FinancePolicy, db?: Queryable) {
  await query(
    `insert into finance_policies (brand_id, settings) values ($1, $2::jsonb)
     on conflict (brand_id) do update set settings = finance_policies.settings || excluded.settings, updated_at = now()`,
    [brandId, JSON.stringify(policy)],
    db,
  );
}

export type ChannelPeriod = {
  channel: string;
  sales: number;
  units: number;
  cogs: number;
  fullPrice: number;
  prevSales: number;
  prevCogs: number;
};

/** The last `weeks` full weeks against the same number of weeks before, by channel. Cost is Shopify's unit cost. */
export async function periodByChannel(brandId: string, weeks: number, db?: Queryable): Promise<ChannelPeriod[]> {
  const rows = await query<Record<string, string>>(
    `with w as (select date_trunc('week', now()) as this_week, make_interval(weeks => $2::int) as span)
     select c.channel,
            coalesce(sum(ol.net_amount) filter (where cur), 0)::text as sales,
            coalesce(sum(ol.net_quantity) filter (where cur), 0)::text as units,
            coalesce(sum(ol.net_quantity * coalesce(v.unit_cost, 0)) filter (where cur), 0)::text as cogs,
            coalesce(sum(ol.quantity * coalesce(v.price, 0)) filter (where cur), 0)::text as full_price,
            coalesce(sum(ol.net_amount) filter (where not cur), 0)::text as prev_sales,
            coalesce(sum(ol.net_quantity * coalesce(v.unit_cost, 0)) filter (where not cur), 0)::text as prev_cogs
       from (values ('pos'), ('online'), ('wholesale')) as c(channel)
       cross join w
       left join lateral (
         select o.id, o.created_at >= w.this_week - w.span as cur
           from orders o
          where o.brand_id = $1 and o.channel = c.channel and o.cancelled_at is null
            and o.created_at >= w.this_week - w.span - w.span and o.created_at < w.this_week) o on true
       left join order_lines ol on ol.order_id = o.id
       left join variants v on v.id = ol.variant_id
      group by c.channel`,
    [brandId, weeks],
    db,
  );
  const order = ["pos", "online", "wholesale"];
  return rows
    .map((r) => ({
      channel: r.channel!,
      sales: Number(r.sales),
      units: Number(r.units),
      cogs: Number(r.cogs),
      fullPrice: Number(r.full_price),
      prevSales: Number(r.prev_sales),
      prevCogs: Number(r.prev_cogs),
    }))
    .sort((a, b) => order.indexOf(a.channel) - order.indexOf(b.channel));
}

export type WeekPoint = { weekStart: Date; channel: string; sales: number; cogs: number };

export async function weeklyByChannel(brandId: string, weeks: number, db?: Queryable): Promise<WeekPoint[]> {
  const rows = await query<{ week_start: Date; channel: string; sales: string; cogs: string }>(
    `select date_trunc('week', o.created_at) as week_start, o.channel,
            sum(ol.net_amount)::text as sales, sum(ol.net_quantity * coalesce(v.unit_cost, 0))::text as cogs
       from orders o
       join order_lines ol on ol.order_id = o.id
       left join variants v on v.id = ol.variant_id
      where o.brand_id = $1 and o.cancelled_at is null and o.channel in ('pos', 'online', 'wholesale')
        and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int)
        and o.created_at < date_trunc('week', now())
      group by 1, 2
      order by 1`,
    [brandId, weeks],
    db,
  );
  return rows.map((r) => ({ weekStart: r.week_start, channel: r.channel, sales: Number(r.sales), cogs: Number(r.cogs) }));
}

export type CategoryMoney = OtbInput & { sales4w: number; cogs4w: number; stockUnits: number; stockRetail: number; cogs13w: number };

/** Per category: four weeks of selling, stock at cost and retail, and open orders due within the horizon. */
export async function categoryMoney(brandId: string, policy: FinancePolicy, db?: Queryable): Promise<CategoryMoney[]> {
  const rows = await query<Record<string, string>>(
    `with sold as (
       select v.product_id,
              sum(ol.net_amount) filter (where o.created_at > now() - interval '28 days') as sales4w,
              sum(ol.net_quantity * coalesce(v.unit_cost, 0)) filter (where o.created_at > now() - interval '28 days') as cogs4w,
              sum(ol.net_quantity * coalesce(v.unit_cost, 0)) as cogs13w
         from order_lines ol join orders o on o.id = ol.order_id join variants v on v.id = ol.variant_id
        where o.brand_id = $1 and o.cancelled_at is null and o.created_at > now() - interval '91 days'
        group by v.product_id),
     stock as (
       select v.product_id, sum(greatest(il.available, 0)) as units,
              sum(greatest(il.available, 0) * coalesce(v.unit_cost, 0)) as cost,
              sum(greatest(il.available, 0) * coalesce(v.price, 0)) as retail
         from inventory_levels il join variants v on v.id = il.variant_id
        where il.brand_id = $1
        group by v.product_id),
     on_order as (
       select v.product_id, sum((l.quantity - l.received_qty) * l.unit_cost) as cost
         from purchase_order_lines l
         join purchase_orders p on p.id = l.po_id
         join variants v on v.id = l.variant_id
        where p.brand_id = $1 and p.status in ('placed', 'in_production', 'shipped')
          and coalesce(p.expected_at, current_date) <= current_date + make_interval(weeks => $2::int)
        group by v.product_id)
     select coalesce(p.category, 'Uncategorised') as category,
            coalesce(sum(sold.sales4w), 0)::text as sales4w, coalesce(sum(sold.cogs4w), 0)::text as cogs4w,
            coalesce(sum(sold.cogs13w), 0)::text as cogs13w,
            coalesce(sum(stock.units), 0)::text as stock_units, coalesce(sum(stock.cost), 0)::text as stock_cost,
            coalesce(sum(stock.retail), 0)::text as stock_retail, coalesce(sum(on_order.cost), 0)::text as on_order_cost
       from products p
       left join sold on sold.product_id = p.id
       left join stock on stock.product_id = p.id
       left join on_order on on_order.product_id = p.id
      where p.brand_id = $1
      group by 1
      having coalesce(sum(sold.cogs13w), 0) > 0 or coalesce(sum(stock.units), 0) > 0 or coalesce(sum(on_order.cost), 0) > 0
      order by coalesce(sum(sold.sales4w), 0) desc`,
    [brandId, policy.horizonWeeks],
    db,
  );
  return rows.map((r) => ({
    category: r.category!,
    sales4w: Number(r.sales4w),
    cogs4w: Number(r.cogs4w),
    cogs13w: Number(r.cogs13w),
    weeklyCogs: Number(r.cogs4w) / 4,
    stockUnits: Number(r.stock_units),
    stockCost: Number(r.stock_cost),
    stockRetail: Number(r.stock_retail),
    onOrderCost: Number(r.on_order_cost),
  }));
}

/** Supplier payments for every order not yet cancelled, from each supplier's deposit and balance terms. */
export async function supplierPayments(brandId: string, db?: Queryable): Promise<Payment[]> {
  const rows = await query<{
    id: string; number: string; status: PoStatus; placed_at: Date | null; ex_factory_date: Date | null; shipped_at: Date | null;
    expected_at: Date | null; value: string; supplier: string; deposit_pct: string; balance_days: number;
  }>(
    `select p.id, p.number, p.status, p.placed_at, p.ex_factory_date, p.shipped_at, p.expected_at,
            coalesce(sum(l.quantity * l.unit_cost), 0)::text as value, s.name as supplier, s.deposit_pct::text, s.balance_days
       from purchase_orders p
       join suppliers s on s.id = p.supplier_id
       left join purchase_order_lines l on l.po_id = p.id
      where p.brand_id = $1 and p.status not in ('cancelled', 'draft')
        and coalesce(p.received_at, current_date) > current_date - 120
      group by p.id, s.name, s.deposit_pct, s.balance_days`,
    [brandId],
    db,
  );
  return rows.flatMap((r) =>
    paymentsFor(
      { id: r.id, number: r.number, status: r.status, placedAt: r.placed_at, exFactoryDate: r.ex_factory_date, shippedAt: r.shipped_at, expectedAt: r.expected_at, value: Number(r.value) },
      { name: r.supplier, depositPct: Number(r.deposit_pct), balanceDays: r.balance_days },
    ),
  );
}
