import { query } from "../db";
import { resolvePeriod, type Period } from "./period";

/** Trading figures for the last full week (Monday to Sunday) against the week before. */

export type ChannelWeek = { channel: string; sales: number; units: number; prevSales: number; prevUnits: number };

export async function channelWeeks(brandId: string): Promise<ChannelWeek[]> {
  const rows = await query<{ channel: string; sales: string; units: string; prev_sales: string; prev_units: string }>(
    `with weeks as (select date_trunc('week', now()) as this_week)
     select c.channel,
            coalesce(sum(ol.net_amount) filter (where o.created_at >= w.this_week - interval '1 week'), 0)::text as sales,
            coalesce(sum(ol.net_quantity) filter (where o.created_at >= w.this_week - interval '1 week'), 0)::text as units,
            coalesce(sum(ol.net_amount) filter (where o.created_at < w.this_week - interval '1 week'), 0)::text as prev_sales,
            coalesce(sum(ol.net_quantity) filter (where o.created_at < w.this_week - interval '1 week'), 0)::text as prev_units
       from (values ('online'), ('pos'), ('wholesale')) as c(channel)
       cross join weeks w
       left join orders o on o.brand_id = $1 and o.channel = c.channel and o.cancelled_at is null
            and o.created_at >= w.this_week - interval '2 weeks' and o.created_at < w.this_week
       left join order_lines ol on ol.order_id = o.id
      group by c.channel`,
    [brandId],
  );
  return rows.map((r) => ({
    channel: r.channel,
    sales: Number(r.sales),
    units: Number(r.units),
    prevSales: Number(r.prev_sales),
    prevUnits: Number(r.prev_units),
  }));
}

export type CategoryRow = {
  category: string;
  sales: number;
  units: number;
  units4w: number;
  stock: number;
  coverWeeks: number | null;
  sellThrough: number | null;
};

export async function categoryTable(brandId: string): Promise<CategoryRow[]> {
  const rows = await query<{ category: string; sales: string; units: string; units4w: string; stock: string }>(
    `with sold as (
       select coalesce(p.category, p.product_type, 'Uncategorised') as category,
              sum(ol.net_amount) filter (where o.created_at >= date_trunc('week', now()) - interval '1 week') as sales,
              sum(ol.net_quantity) filter (where o.created_at >= date_trunc('week', now()) - interval '1 week') as units,
              sum(ol.net_quantity) as units4w
         from orders o
         join order_lines ol on ol.order_id = o.id
         join variants v on v.id = ol.variant_id
         join products p on p.id = v.product_id
        where o.brand_id = $1 and o.cancelled_at is null
          and o.created_at >= date_trunc('week', now()) - interval '4 weeks' and o.created_at < date_trunc('week', now())
        group by 1
     ), stock as (
       select coalesce(p.category, p.product_type, 'Uncategorised') as category, sum(greatest(il.available, 0)) as stock
         from inventory_levels il
         join variants v on v.id = il.variant_id
         join products p on p.id = v.product_id
         join locations l on l.id = il.location_id and l.kind in ('store', 'warehouse')
        where il.brand_id = $1
        group by 1
     )
     select coalesce(s.category, k.category) as category,
            coalesce(s.sales, 0)::text as sales, coalesce(s.units, 0)::text as units,
            coalesce(s.units4w, 0)::text as units4w, coalesce(k.stock, 0)::text as stock
       from sold s full join stock k on k.category = s.category
      order by coalesce(s.sales, 0) desc, 1`,
    [brandId],
  );
  return rows.map((r) => {
    const units4w = Number(r.units4w ?? 0);
    const stock = Number(r.stock);
    return {
      category: r.category,
      sales: Number(r.sales),
      units: Number(r.units),
      units4w,
      stock,
      coverWeeks: units4w > 0 ? stock / (units4w / 4) : null,
      sellThrough: units4w + stock > 0 ? units4w / (units4w + stock) : null,
    };
  });
}

export type StyleRow = { label: string; title: string; color: string; handle: string | null; imageUrl: string | null; category: string; units: number; sales: number; stock: number; coverWeeks: number | null };

/**
 * The best-selling styles and colours last week, everywhere or in one region
 * (its stores and the online orders shipped there; wholesale has no region).
 * In a region, stock is what its stores hold, or the warehouse's when it has
 * no store.
 */
export async function topStyles(
  brandId: string,
  limit = 20,
  region: { matches: string[] } | null = null,
  period: Period = resolvePeriod({}),
): Promise<StyleRow[]> {
  const codes = region ? region.matches : null;
  // Cover is about now, so it always uses the last four full weeks' rate, whatever the frame.
  const recent = resolvePeriod({ period: "1m" });
  const rows = await query<{ label: string; title: string; color: string; handle: string | null; image_url: string | null; category: string; units: string; sales: string; units4w: string | null; stock: string }>(
    `with here as (
       select l.id from locations l
        where l.brand_id = $1 and l.kind = 'store' and $3::text[] is not null
          and (upper(l.country) = any($3)
               or upper(l.country) || '-' || upper(regexp_replace(coalesce(l.region, ''), '^[A-Za-z]{2}-', '')) = any($3))
     ), lines as (
       select o.created_at, v.product_id, coalesce(v.color, '') as color, ol.net_quantity, ol.net_amount
         from orders o join order_lines ol on ol.order_id = o.id join variants v on v.id = ol.variant_id
        where o.brand_id = $1 and o.cancelled_at is null
          and o.created_at >= (least($4::date, $6::date))::timestamp at time zone 'UTC'
          and o.created_at < (greatest($5::date, $7::date) + 1)::timestamp at time zone 'UTC'
          and ($3::text[] is null or (o.channel <> 'wholesale' and (o.region_code = any($3) or split_part(o.region_code, '-', 1) = any($3))))
     ), sold as (
       select product_id, color, sum(net_quantity) as units, sum(net_amount) as sales
         from lines
        where created_at >= ($4::date)::timestamp at time zone 'UTC'
          and created_at < ($5::date + 1)::timestamp at time zone 'UTC'
        group by 1, 2
       having sum(net_quantity) > 0
     ), rate as (
       select product_id, color, sum(net_quantity) as units4w
         from lines
        where created_at >= ($6::date)::timestamp at time zone 'UTC'
          and created_at < ($7::date + 1)::timestamp at time zone 'UTC'
        group by 1, 2
     ), stock as (
       select v.product_id, coalesce(v.color, '') as color, sum(greatest(il.available, 0)) as stock
         from inventory_levels il join variants v on v.id = il.variant_id
         join locations l on l.id = il.location_id
        where il.brand_id = $1
          and case when $3::text[] is null then l.kind in ('store', 'warehouse')
                   when exists (select 1 from here) then l.id in (select id from here)
                   else l.kind = 'warehouse' end
        group by 1, 2
     )
     select case when s.color = '' then p.title else p.title || ' / ' || s.color end as label, p.title, s.color, p.handle, p.image_url,
            coalesce(p.category, p.product_type, 'Uncategorised') as category,
            s.units::text as units, coalesce(s.sales, 0)::text as sales,
            r.units4w::text as units4w, coalesce(k.stock, 0)::text as stock
       from sold s
       join products p on p.id = s.product_id
       left join rate r on r.product_id = s.product_id and r.color = s.color
       left join stock k on k.product_id = s.product_id and k.color = s.color
      order by s.units desc, label
      limit $2`,
    [brandId, limit, codes, period.from, period.to, recent.from, recent.to],
  );
  return rows.map((r) => {
    const units4w = Number(r.units4w);
    const stock = Number(r.stock);
    return {
      label: r.label,
      title: r.title,
      color: r.color,
      handle: r.handle,
      imageUrl: r.image_url,
      category: r.category,
      units: Number(r.units),
      sales: Number(r.sales),
      stock,
      coverWeeks: units4w > 0 ? stock / (units4w / 4) : null,
    };
  });
}
