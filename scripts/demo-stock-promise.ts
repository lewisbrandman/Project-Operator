import "./_env";
import { closePool, query, queryOne } from "../src/lib/db";
import { loadKeySizes } from "../src/lib/merch/load";

/**
 * Stock stories for the Stock promise rule on a demo brand: two good sellers
 * with a key size sold out online, and one running down to under three weeks
 * of cover everywhere. The stock is made up, like the rest of the demo's.
 *
 *   npx tsx scripts/demo-stock-promise.ts            (the demo user's brand)
 *   npx tsx scripts/demo-stock-promise.ts --brand-id <uuid>
 */
export async function seedStockPromise(brandId: string) {
  const keySizes = await loadKeySizes(brandId);
  // Good sellers with their sizes in stock, not new and not a front door; the top three are left alone.
  const styles = await query<{ product_id: string; color: string; title: string; category: string | null; weekly: number }>(
    `with sold as (
       select v.product_id, coalesce(v.color, '') as color, sum(ol.net_quantity)::float8 / 4 as weekly
         from order_lines ol join orders o on o.id = ol.order_id join variants v on v.id = ol.variant_id
        where o.brand_id = $1 and o.cancelled_at is null and o.channel in ('online', 'pos') and o.created_at > now() - interval '28 days'
        group by 1, 2)
     select s.product_id, s.color, p.title, p.category, s.weekly
       from sold s join products p on p.id = s.product_id
      where upper(coalesce(p.status, 'ACTIVE')) = 'ACTIVE' and not ('new' = any(p.tags))
        and not exists (select 1 from style_retention r where r.brand_id = $1 and s.product_id = any(r.product_ids) and r.first_buyers >= 100 and r.lift >= 1.2)
      order by s.weekly desc`,
    [brandId],
  );
  const picks = { keySize: [styles[3], styles[6]].filter(Boolean), cover: styles[9] };
  const done: string[] = [];
  for (const s of picks.keySize) {
    const size = [...(keySizes.get(s!.category ?? "") ?? [])][0];
    if (!size) continue;
    await query(
      `update inventory_levels il set available = 0, on_hand = 0
         from variants v, locations l
        where il.variant_id = v.id and l.id = il.location_id and l.kind in ('warehouse', 'online')
          and v.product_id = $1 and coalesce(v.color, '') = $2 and v.size = $3`,
      [s!.product_id, s!.color, size],
    );
    done.push(`${s!.title} ${s!.color}: size ${size} out online`);
  }
  if (picks.cover) {
    const s = picks.cover;
    const sizes = (await queryOne<{ n: number }>(`select count(*)::int as n from variants where product_id = $1 and coalesce(color, '') = $2`, [s.product_id, s.color]))!.n;
    const locations = (await queryOne<{ n: number }>(
      `select count(distinct il.location_id)::int as n from inventory_levels il join variants v on v.id = il.variant_id where v.product_id = $1 and coalesce(v.color, '') = $2`,
      [s.product_id, s.color],
    ))!.n;
    // About two weeks of cover, spread over every size and location that holds it.
    const each = Math.max(1, Math.round((s.weekly * 2) / Math.max(1, sizes * locations)));
    await query(
      `update inventory_levels il set available = least(il.available, $3), on_hand = least(il.on_hand, $3)
         from variants v where il.variant_id = v.id and v.product_id = $1 and coalesce(v.color, '') = $2`,
      [s.product_id, s.color, each],
    );
    done.push(`${s.title} ${s.color}: about two weeks of cover`);
  }
  return done;
}

async function main() {
  const flag = process.argv.indexOf("--brand-id");
  const brandId =
    flag > 0 ? process.argv[flag + 1]! : (await queryOne<{ id: string }>(`select b.id from brands b where b.is_demo order by b.created_at desc limit 1`))?.id;
  if (!brandId) throw new Error("No demo brand. Run npm run db:seed-demo first.");
  for (const line of await seedStockPromise(brandId)) console.log(line);
}

if (process.argv[1]?.endsWith("demo-stock-promise.ts")) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(closePool);
}
