import { query, queryOne, type Queryable } from "@/lib/db";
import { type BgNbd, type GammaGamma } from "./ltv";
import { customerNumber, frontDoorCall, inHoldout, type ListId, LISTS, type ModelNotes, PROTECT, secondOrderSchedule, SEGMENTS, type Segment } from "./customers";

export type Model = { fittedAt: Date; asOf: Date; customers: number; bgnbd: BgNbd; gammaGamma: GammaGamma | null; notes: ModelNotes };

export async function loadModel(brandId: string, db?: Queryable): Promise<Model | null> {
  const row = await queryOne<{ fitted_at: Date; as_of: Date; customers: number; bgnbd: BgNbd; gamma_gamma: GammaGamma | null; notes: ModelNotes }>(
    `select fitted_at, as_of, customers, bgnbd, gamma_gamma, notes from ltv_models where brand_id = $1`,
    [brandId],
    db,
  );
  return row ? { fittedAt: row.fitted_at, asOf: row.as_of, customers: row.customers, bgnbd: row.bgnbd, gammaGamma: row.gamma_gamma, notes: row.notes } : null;
}

export type SegmentRow = { segment: Segment; customers: number; orders: number; spend: number; value: number; alive: number };

export async function segmentSummary(brandId: string, db?: Queryable) {
  const rows = await query<{ segment: Segment; customers: number; orders: string; spend: string; value: string; alive: string }>(
    `select segment, count(*)::int as customers, avg(orders) as orders, avg(spend) as spend, sum(value_52w) as value, avg(p_alive) as alive
       from customer_values where brand_id = $1 group by segment`,
    [brandId],
    db,
  );
  const by = new Map(rows.map((r) => [r.segment, r]));
  return SEGMENTS.map((segment): SegmentRow => {
    const r = by.get(segment);
    return { segment, customers: r?.customers ?? 0, orders: Number(r?.orders ?? 0), spend: Number(r?.spend ?? 0), value: Number(r?.value ?? 0), alive: Number(r?.alive ?? 0) };
  });
}

export async function customerTotals(brandId: string, db?: Queryable) {
  const row = await queryOne<{ customers: number; repeat: number; value: string; top_value: string; spend: string }>(
    `with ranked as (select value_52w, orders, spend, ntile(10) over (order by value_52w desc) as decile from customer_values where brand_id = $1)
     select count(*)::int as customers, count(*) filter (where orders > 1)::int as repeat, coalesce(sum(value_52w), 0) as value,
            coalesce(sum(value_52w) filter (where decile = 1), 0) as top_value, coalesce(sum(spend), 0) as spend
       from ranked`,
    [brandId],
    db,
  );
  return {
    customers: row?.customers ?? 0,
    repeat: row?.repeat ?? 0,
    value: Number(row?.value ?? 0),
    topValue: Number(row?.top_value ?? 0),
    spend: Number(row?.spend ?? 0),
  };
}

export const COHORT_AGES = [30, 60, 90, 180] as const;

export type CohortRow = {
  month: string;
  customers: number;
  /** Share with a second order within each age; null until every customer in the month is that old. */
  reordered: (number | null)[];
  spend90: number | null;
  value: number;
  holiday: boolean;
};

/** Customers by the month of their first order, compared at the same age. */
export async function cohorts(brandId: string, asOf: Date, db?: Queryable): Promise<CohortRow[]> {
  const rows = await query<Record<string, string | number | null> & { month: string; customers: number; month_end: Date }>(
    `select to_char(date_trunc('month', first_order_at), 'YYYY-MM') as month,
            max(first_order_at) as month_end, count(*)::int as customers,
            ${COHORT_AGES.map((d) => `avg((second_order_at is not null and second_order_at <= first_order_at + interval '${d} days')::int) as r${d}`).join(", ")},
            avg(spend_90d) as spend90, avg(value_52w) as value
       from customer_values where brand_id = $1
      group by 1 order by 1`,
    [brandId],
    db,
  );
  return rows.map((r) => {
    const ageOfYoungest = (asOf.getTime() - new Date(r.month_end).getTime()) / 86_400_000;
    const month = r.month;
    return {
      month,
      customers: r.customers,
      reordered: COHORT_AGES.map((d) => (ageOfYoungest >= d ? Number(r[`r${d}`]) : null)),
      spend90: ageOfYoungest >= 90 && r.spend90 !== null ? Number(r.spend90) : null,
      value: Number(r.value ?? 0),
      holiday: month.endsWith("-11") || month.endsWith("-12"),
    };
  });
}

export type FrontDoorRow = {
  family: string;
  title: string;
  imageUrl: string | null;
  color: string | null;
  category: string | null;
  firstBuyers: number;
  returned: number;
  expected: number;
  liftRaw: number | null;
  lift: number;
  vsBrand: number;
  discountedShare: number;
  storeShare: number;
  value: number | null;
  units: { firstFull: number; firstDeep: number; returning: number };
  call: ReturnType<typeof frontDoorCall>;
  sizesOnline: number;
  sizesTotal: number;
};

/** Each style family's front-door score, with a photo and its online size run for the stock check. */
export async function frontDoors(brandId: string, db?: Queryable): Promise<FrontDoorRow[]> {
  const rows = await query<{
    family: string; title: string; image_url: string | null; color: string | null; category: string | null; first_buyers: number; returned: number;
    expected: string; lift_raw: string | null; lift: string; vs_brand: string; discounted_share: string; store_share: string; value_52w: string | null;
    units_first_full: number; units_first_deep: number; units_returning: number; sizes_online: number; sizes_total: number;
  }>(
    `select s.*, p.image_url, p.category, v.color, coalesce(sz.online, 0)::int as sizes_online, coalesce(sz.total, 0)::int as sizes_total
       from style_retention s
       left join lateral (select id, image_url, category from products where id = any(s.product_ids) order by image_url is null, created_at_shopify desc nulls last limit 1) p on true
       left join lateral (select color from variants where product_id = p.id and color is not null limit 1) v on true
       left join lateral (
         select count(distinct x.size) filter (where x.available > 0) as online, count(distinct x.size) as total
           from (select va.size, coalesce(sum(il.available) filter (where loc.kind in ('warehouse', 'online')), 0) as available
                   from variants va
                   left join inventory_levels il on il.variant_id = va.id
                   left join locations loc on loc.id = il.location_id
                  where va.product_id = any(s.product_ids)
                  group by va.size) x) sz on true
      where s.brand_id = $1
      order by s.first_buyers >= 100 desc, s.lift desc`,
    [brandId],
    db,
  );
  return rows.map((r) => {
    const base = {
      first_buyers: r.first_buyers,
      lift: Number(r.lift),
      vs_brand: Number(r.vs_brand),
      discounted_share: Number(r.discounted_share),
      units_first_full: r.units_first_full,
      units_first_deep: r.units_first_deep,
      units_returning: r.units_returning,
    };
    return {
      family: r.family,
      title: r.title,
      imageUrl: r.image_url,
      color: r.color,
      category: r.category,
      firstBuyers: r.first_buyers,
      returned: r.returned,
      expected: Number(r.expected),
      liftRaw: r.lift_raw === null ? null : Number(r.lift_raw),
      lift: base.lift,
      vsBrand: base.vs_brand,
      discountedShare: base.discounted_share,
      storeShare: Number(r.store_share),
      value: r.value_52w === null ? null : Number(r.value_52w),
      units: { firstFull: r.units_first_full, firstDeep: r.units_first_deep, returning: r.units_returning },
      call: frontDoorCall(base),
      sizesOnline: r.sizes_online,
      sizesTotal: r.sizes_total,
    };
  });
}

/** ref is the person's main shop record; otherRefs are their other shop records, for tools that match on any of them. */
export type ListMember = { ref: string; otherRefs: string[]; value: number; alive: number; holdout: boolean; detail?: Record<string, string | number | null> };

/** Who is on each list, and who is held out of it. */
export async function listMembers(brandId: string, list: ListId, db?: Queryable): Promise<ListMember[]> {
  const where: Record<ListId, string> = {
    second_order: `segment = 'second_order_due'`,
    protect_full_price: `orders >= ${PROTECT.minOrders} and full_price_share >= ${PROTECT.fullPriceShare}`,
    // Valuable if still active: predicted value divided by the chance they are.
    win_back: `p_alive < 0.5 and value_52w / nullif(p_alive, 0) >= (select percentile_cont(0.7) within group (order by value_52w / nullif(p_alive, 0)) from customer_values where brand_id = $1)`,
    both_channels: `orders >= 2 and cardinality(channels) = 1
      and value_52w > (select percentile_cont(0.5) within group (order by value_52w) from customer_values where brand_id = $1)
      and first_region in (select distinct region_code from orders where brand_id = $1 and channel = 'pos' and region_code is not null)`,
  };
  const rows = await query<{
    customer_ref: string;
    value_52w: string;
    p_alive: string;
    orders: number;
    first_order_at: Date;
    full_price_share: string | null;
    first_full_price: boolean | null;
    first_family: string | null;
    first_size: string | null;
    other_refs: string[];
  }>(
    `select customer_ref, value_52w, p_alive, orders, first_order_at, full_price_share, first_full_price, first_family, first_size,
            coalesce((select array_agg(ci.customer_ref order by ci.customer_ref) from customer_identities ci
                       where ci.brand_id = $1 and ci.person_ref = customer_values.customer_ref
                         and ci.customer_ref <> customer_values.customer_ref and ci.customer_ref not like 'email:%'), '{}') as other_refs
       from customer_values
      -- A person known only from guest checkouts has no shop record to send to.
      where brand_id = $1 and customer_ref not like 'email:%' and ${where[list]} order by value_52w desc`,
    [brandId],
    db,
  );
  const members: (ListMember & { row: (typeof rows)[number] })[] = rows.map((r) => ({
    ref: r.customer_ref,
    otherRefs: r.other_refs,
    value: Number(r.value_52w),
    alive: Number(r.p_alive),
    holdout: inHoldout(list, r.customer_ref, LISTS[list].holdoutPct),
    row: r,
  }));
  if (list === "protect_full_price") {
    for (const m of members) m.detail = { orders: m.row.orders, full_price_share: Number(m.row.full_price_share).toFixed(2) };
  }
  if (list === "second_order" && members.length) {
    const model = await loadModel(brandId, db);
    const schedule = model ? secondOrderSchedule(model.notes.secondOrder) : null;
    const { picksFor, titleOf } = await secondOrderCatalog(brandId, db);
    const now = Date.now();
    for (const m of members) {
      const days = (now - new Date(m.row.first_order_at).getTime()) / 86_400_000;
      const picks = picksFor(m.row.first_family, m.row.first_size);
      m.detail = {
        message: schedule && schedule.twoMessages && days >= schedule.second ? 2 : 1,
        first_style: m.row.first_family ? titleOf(m.row.first_family) : null,
        size: m.row.first_size,
        pick_1: picks[0] ?? null,
        pick_2: picks[1] ?? null,
        pick_3: picks[2] ?? null,
        discount: m.row.first_full_price === false ? "allowed" : "none",
      };
    }
  }
  return members.map(({ row: _row, ...m }) => m);
}

/**
 * A style's character, read from its name: bold (prints, graphics, flock,
 * jacquard, reversible, stripes) or classic. A bold buyer is offered bold
 * pieces first, a classic buyer classic ones.
 */
export type Look = "bold" | "classic";
/** A pairing counts as cross-sell when its buyers bought it this much more often than everyone did, and enough of them did. */
export const CROSS_SELL = { minLift: 1.2, minCustomers: 20 };
const BOLD_STYLE = /all[ -]?over|\bflock|\bprint|graphic|jacquard|emboss|hydrochromic|reversible|stripe|camo|tie[ -]?dye|colou?r[ -]?block|bubble|monogram/i;
const NEUTRAL_COLOUR = /black|white|navy|grey|gray|heather|charcoal|cream|ecru|beige|khaki|oat|stone|sand|natural|bone|ivory|taupe/i;
export const lookOf = (title: string): Look => (BOLD_STYLE.test(title) ? "bold" : "classic");
export const boldColour = (color: string | null) => !!color && !NEUTRAL_COLOUR.test(color);

/**
 * What a Second order message can suggest: for a first style family, the
 * families its customers most often bought next (the brand's own when the
 * family is too thin), as product handles in stock online in the customer's
 * size. Never the family they started with. Families of the same character
 * as theirs come first, then the rest, then other in-stock families of their
 * character; within a family, a colour as bold or as quiet as their style.
 */
export async function secondOrderCatalog(brandId: string, db?: Queryable) {
  const [picks, stock] = await Promise.all([
    query<{ family: string; next_family: string; lift: string | null; customers: number; share: string }>(
      `select family, next_family, lift, customers, share from second_order_picks where brand_id = $1 order by family, rank`,
      [brandId],
      db,
    ),
    query<{ family: string; title: string; size: string; handle: string | null; color: string | null; units: number }>(
      `select lower(btrim(p.title)) as family, p.title, coalesce(v.size, '') as size, p.handle, max(v.color) as color, sum(greatest(il.available, 0))::int as units
         from variants v join products p on p.id = v.product_id
         join inventory_levels il on il.variant_id = v.id
         join locations l on l.id = il.location_id and l.is_active and l.kind in ('warehouse', 'online')
        where v.brand_id = $1 and upper(coalesce(p.status, 'ACTIVE')) = 'ACTIVE'
        group by 1, 2, 3, 4 having sum(greatest(il.available, 0)) > 0
        order by units desc`,
      [brandId],
      db,
    ),
  ]);
  const next = new Map<string, string[]>();
  const pairedWith = new Map<string, string[]>();
  const buyersOf = new Map<string, number>();
  for (const p of picks) {
    if (p.family !== "*" && Number(p.share) > 0 && !buyersOf.has(p.family)) buyersOf.set(p.family, Math.round(p.customers / Number(p.share)));
    next.set(p.family, [...(next.get(p.family) ?? []), p.next_family]);
    if (p.family !== "*" && p.next_family !== p.family && Number(p.lift ?? 0) >= CROSS_SELL.minLift && p.customers >= CROSS_SELL.minCustomers)
      pairedWith.set(p.family, [...(pairedWith.get(p.family) ?? []), p.next_family]);
  }
  const titles = new Map<string, string>();
  const bySize = new Map<string, { handle: string; color: string | null }[]>();
  const anySize = new Map<string, { handle: string; color: string | null }[]>();
  const byStock: string[] = [];
  for (const s of stock) {
    if (!titles.has(s.family)) {
      titles.set(s.family, s.title);
      byStock.push(s.family);
    }
    if (!s.handle) continue;
    const add = (m: Map<string, { handle: string; color: string | null }[]>, k: string) => {
      const list = m.get(k) ?? [];
      if (!list.some((x) => x.handle === s.handle)) list.push({ handle: s.handle!, color: s.color });
      m.set(k, list);
    };
    add(bySize, `${s.family}|${s.size}`);
    add(anySize, s.family);
  }
  const titleOf = (family: string) => titles.get(family) ?? family.replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    titleOf,
    lookOfFamily: (family: string | null): Look | null => (family ? lookOf(titleOf(family)) : null),
    /**
     * Picks for one customer. Cross-sell first: the families buyers of theirs
     * went on to buy far more than everyone else did. When those run short,
     * families of the same look (bold or classic), then the rest. `basis` is
     * "came_back" only when every pick is a cross-sell pick, so the note
     * can say so truthfully.
     */
    picksDetail,
    picksFor(family: string | null, size: string | null, count = 3) {
      return picksDetail(family, size, count).handles;
    },
  };

  /** `buyers`: how many who started with this family came back for a second order, the base of the cross-sell read. */
  function picksDetail(family: string | null, size: string | null, count = 3): { handles: string[]; basis: "came_back" | "style"; buyers: number | null } {
      const look = family ? lookOf(titleOf(family)) : null;
      const handleOf = (f: string) => {
        const options = (size ? bySize.get(`${f}|${size}`) : anySize.get(f)) ?? [];
        return (look ? options.find((o) => boldColour(o.color) === (look === "bold")) : undefined)?.handle ?? options[0]?.handle;
      };
      const out: string[] = [];
      const used = new Set<string>(family ? [family] : []);
      const take = (f: string) => {
        if (used.has(f) || out.length >= count) return;
        const h = handleOf(f);
        if (h && !out.includes(h)) out.push(h), used.add(f);
      };
      for (const f of family ? pairedWith.get(family) ?? [] : []) take(f);
      const fromData = out.length;
      const ordered = [...new Set([...(family ? next.get(family) ?? [] : []), ...(next.get("*") ?? [])])];
      const same = look ? ordered.filter((f) => lookOf(titleOf(f)) === look) : ordered;
      const rest = look ? ordered.filter((f) => lookOf(titleOf(f)) !== look) : [];
      const more = look ? byStock.filter((f) => !ordered.includes(f) && lookOf(titleOf(f)) === look) : [];
      for (const f of [...same, ...more, ...rest]) take(f);
      const basis = out.length > 0 && fromData === out.length ? "came_back" : "style";
      return { handles: out, basis, buyers: basis === "came_back" && family ? (buyersOf.get(family) ?? null) : null };
  }
}

/** What customers who started with each family bought next, for the Outreach page. */
export async function secondOrderPicksSummary(brandId: string, limit = 8, db?: Queryable) {
  const rows = await query<{ family: string; starters: number; next_family: string; share: string; rank: number; title: string | null; next_title: string | null; image_url: string | null; color: string | null; category: string | null }>(
    `with starters as (
       select first_family as family, count(*)::int as starters from customer_values
        where brand_id = $1 and first_family is not null group by 1 order by 2 desc limit $2),
     titles as (
       select distinct on (lower(btrim(p.title))) lower(btrim(p.title)) as family, p.title, p.image_url, v.color, p.category
         from products p left join variants v on v.product_id = p.id
        where p.brand_id = $1 order by lower(btrim(p.title)), p.image_url is null, p.created_at_shopify desc nulls last)
     select s.family, s.starters, k.next_family, k.share, k.rank, t.title, n.title as next_title, t.image_url, t.color, t.category
       from starters s join second_order_picks k on k.brand_id = $1 and k.family = s.family and k.rank <= 3 and k.next_family <> s.family
       left join titles t on t.family = s.family left join titles n on n.family = k.next_family
      order by s.starters desc, k.rank`,
    [brandId, limit],
    db,
  );
  const out: { family: string; title: string; starters: number; imageUrl: string | null; color: string | null; category: string | null; next: { title: string; share: number }[] }[] = [];
  for (const r of rows) {
    let f = out.find((x) => x.family === r.family);
    if (!f) out.push((f = { family: r.family, title: r.title ?? r.family, starters: r.starters, imageUrl: r.image_url, color: r.color, category: r.category, next: [] }));
    f.next.push({ title: r.next_title ?? r.next_family, share: Number(r.share) });
  }
  return out;
}

export async function listSummaries(brandId: string, db?: Queryable) {
  const ids = Object.keys(LISTS) as ListId[];
  const members = await Promise.all(ids.map((id) => listMembers(brandId, id, db)));
  return ids.map((id, i) => {
    const m = members[i]!;
    const held = m.filter((x) => x.holdout);
    return { id, ...LISTS[id], total: m.length, sending: m.length - held.length, held: held.length, value: m.reduce((s, x) => s + x.value, 0) };
  });
}

/** A list as CSV for an email tool: Shopify customer id, which group, what to say, and the scores behind it. */
export function listCsv(list: ListId, members: ListMember[]) {
  const extra = list === "second_order" ? ["message", "first_style", "size", "pick_1", "pick_2", "pick_3", "discount"] : list === "protect_full_price" ? ["orders", "full_price_share"] : [];
  const apply = LISTS[list].kind === "protect" ? "protect" : "send";
  const cell = (v: string | number | null | undefined) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [
    ["shopify_customer_id", "group", ...extra, "predicted_value_52w", "chance_still_buying", "same_person_other_ids"].join(","),
    ...members.map((m) =>
      [
        customerNumber(m.ref),
        m.holdout ? "hold_back" : apply,
        ...extra.map((k) => cell(m.detail?.[k])),
        m.value.toFixed(2),
        m.alive.toFixed(3),
        m.otherRefs.map(customerNumber).join(" "),
      ].join(","),
    ),
  ];
  return `${lines.join("\n")}\n`;
}
