import { query, queryOne, type Queryable } from "../db";

/**
 * Capital: where it is deployed (stock, wholesale receivables, deposits paid
 * on orders not yet landed), what each category earns on the stock it holds,
 * and what each way of funding it would cost a year.
 *
 * The rates are starting points a brand replaces with its own quotes. Sources
 * for the defaults (December 2026): SOFR 4.19% on Dec 23 (was 4.17% on Dec 17, sofrrate.com); bank
 * revolvers SOFR + 1.75 to 2.75 and non-bank ABL SOFR + 4.00 to 4.50 (ABF
 * Journal, July 2026); 91% of 2026 middle-market buyout loans priced under
 * SOFR + 5.50 (Capstone Partners, Q3 2026); revenue-linked e-commerce
 * financing 15 to 45% APR (Eightx, 2026).
 */
export type CapitalSettings = {
  /** Percent a year. */
  sofr: number;
  ablSpread: number;
  /** The facility's size; 0 means the borrowing base is the limit. */
  ablLimit: number;
  /** Percent of stock at cost the lender advances against. */
  inventoryAdvance: number;
  /** Percent of wholesale receivables the lender advances against. */
  receivablesAdvance: number;
  /** Percent a year on the undrawn part of the facility. */
  unusedFee: number;
  nonBankAblSpread: number;
  nonBankInventoryAdvance: number;
  privateCreditSpread: number;
  /** All-in percent a year for revenue-based or inventory financing. */
  revenueBasedRate: number;
  /** Illustrative cost of equity, percent a year. */
  equityCost: number;
  /** Days wholesale accounts take to pay. */
  receivableDays: number;
  /** Extra days a supplier could give on balances. */
  extraSupplierDays: number;
  /** Marketing spend a month, all channels; 0 means not entered. */
  marketingMonthly: number;
  /** Cash the brand can put into stock without borrowing; 0 means not entered. Private to the brand. */
  cashOnHand: number;
  /** What that cash earns where it sits, percent a year: what funding stock from it gives up. */
  cashYield: number;
};

export const DEFAULT_CAPITAL: CapitalSettings = {
  // SOFR 4.19% on 23 Dec 2026, as read by the research thread (db/directory/disclosed-terms.json).
  sofr: 4.19,
  ablSpread: 2.25,
  ablLimit: 0,
  inventoryAdvance: 55,
  receivablesAdvance: 85,
  unusedFee: 0.375,
  nonBankAblSpread: 4.25,
  nonBankInventoryAdvance: 65,
  privateCreditSpread: 6,
  revenueBasedRate: 20,
  equityCost: 25,
  receivableDays: 45,
  extraSupplierDays: 30,
  marketingMonthly: 0,
  cashOnHand: 0,
  // Money-market funds: Crane 100 Money Fund Index 7-day yield 3.98% (cranedata.com ticker, 25 Dec 2026).
  cashYield: 3.98,
};

export async function loadCapitalSettings(brandId: string, db?: Queryable): Promise<CapitalSettings> {
  const row = await queryOne<{ settings: { capital?: Partial<CapitalSettings> } }>(`select settings from finance_policies where brand_id = $1`, [brandId], db);
  return { ...DEFAULT_CAPITAL, ...(row?.settings?.capital ?? {}) };
}

export async function saveCapitalSettings(brandId: string, capital: CapitalSettings, db?: Queryable) {
  await query(
    `insert into finance_policies (brand_id, settings) values ($1, jsonb_build_object('capital', $2::jsonb))
     on conflict (brand_id) do update set settings = finance_policies.settings || jsonb_build_object('capital', $2::jsonb), updated_at = now()`,
    [brandId, JSON.stringify(capital)],
    db,
  );
}

/** Money tied up today. */
export async function capitalTiedUp(brandId: string, receivableDays: number, db?: Queryable) {
  const row = await queryOne<{ receivables: number; deposits: number; balances: number; cogs13: number }>(
    `select
       (select coalesce(sum(l.net_amount), 0) from orders o join order_lines l on l.order_id = o.id
         where o.brand_id = $1 and o.channel = 'wholesale' and o.cancelled_at is null and o.created_at >= now() - make_interval(days => $2::int))::float8 as receivables,
       (select coalesce(sum(l.quantity * l.unit_cost * s.deposit_pct / 100.0), 0)
          from purchase_orders p join suppliers s on s.id = p.supplier_id join purchase_order_lines l on l.po_id = p.id
         where p.brand_id = $1 and p.status in ('placed', 'in_production', 'shipped') and p.placed_at <= current_date)::float8 as deposits,
       (select coalesce(sum(l.quantity * l.unit_cost * (100 - s.deposit_pct) / 100.0), 0)
          from purchase_orders p join suppliers s on s.id = p.supplier_id join purchase_order_lines l on l.po_id = p.id
         where p.brand_id = $1 and p.status in ('placed', 'in_production', 'shipped'))::float8 as balances,
       (select coalesce(sum(l.net_quantity * coalesce(v.unit_cost, 0)), 0) from orders o join order_lines l on l.order_id = o.id join variants v on v.id = l.variant_id
         where o.brand_id = $1 and o.cancelled_at is null and o.created_at >= now() - interval '91 days')::float8 as cogs13`,
    [brandId, receivableDays],
    db,
  );
  return row ?? { receivables: 0, deposits: 0, balances: 0, cogs13: 0 };
}

/** Cost of goods by supplier over the last `weeks` full weeks: who the money for sold goods went to. */
export async function cogsBySupplier(brandId: string, weeks: number, db?: Queryable) {
  return query<{ supplier: string | null; cogs: number }>(
    `select s.name as supplier, sum(l.net_quantity * coalesce(v.unit_cost, 0))::float8 as cogs
       from orders o join order_lines l on l.order_id = o.id join variants v on v.id = l.variant_id join products p on p.id = v.product_id
       left join suppliers s on s.id = p.supplier_id
      where o.brand_id = $1 and o.cancelled_at is null
        and o.created_at >= date_trunc('week', now()) - make_interval(weeks => $2::int) and o.created_at < date_trunc('week', now())
      group by s.name order by 2 desc`,
    [brandId, weeks],
    db,
  );
}

export type FundingOption = {
  id: string;
  name: string;
  /** Percent a year, all in. */
  rate: number;
  /** How much it can fund; null when it is sized on other things (earnings, ownership). */
  capacity: number | null;
  /** Cost a year to fund `need`, or the part it can. */
  cost: number;
  funds: number;
  terms: string;
};

/** Each way of funding `need`, cheapest first. */
export function fundingOptions(
  c: CapitalSettings,
  tied: { inventory: number; receivables: number; annualCogs: number },
  need: number,
): FundingOption[] {
  const base = (c.inventoryAdvance / 100) * tied.inventory + (c.receivablesAdvance / 100) * tied.receivables;
  const ablCap = c.ablLimit > 0 ? Math.min(c.ablLimit, base) : base;
  const nonBankCap = (c.nonBankInventoryAdvance / 100) * tied.inventory + (c.receivablesAdvance / 100) * tied.receivables;
  const supplierCap = (c.extraSupplierDays / 365) * tied.annualCogs;
  const opt = (id: string, name: string, rate: number, capacity: number | null, terms: string, extra = 0): FundingOption => {
    const funds = capacity === null ? need : Math.min(need, capacity);
    return { id, name, rate, capacity, funds, cost: (funds * rate) / 100 + extra, terms };
  };
  const ablDrawn = Math.min(need, ablCap);
  const unused = c.ablLimit > 0 ? Math.max(0, c.ablLimit - ablDrawn) * (c.unusedFee / 100) : 0;
  return [
    opt("supplier_terms", `${c.extraSupplierDays} more days from suppliers`, 0, supplierCap, "Often costs 1 to 2% on price"),
    opt("abl", "ABL, bank", c.sofr + c.ablSpread, ablCap, `SOFR + ${c.ablSpread}% · ${c.inventoryAdvance}% of stock, ${c.receivablesAdvance}% of receivables`, unused),
    opt("abl_nonbank", "ABL, non-bank lender", c.sofr + c.nonBankAblSpread, nonBankCap, `SOFR + ${c.nonBankAblSpread}% · ${c.nonBankInventoryAdvance}% of stock`),
    opt("private_credit", "Private credit term loan", c.sofr + c.privateCreditSpread, null, `SOFR + ${c.privateCreditSpread}% · sized on earnings`),
    opt("revenue_based", "Revenue-based or inventory financing", c.revenueBasedRate, null, "Repaid from sales · often 15 to 45% a year"),
    opt("equity", "Private equity or a minority investor", c.equityCost, null, "No interest · costs ownership · illustrative rate"),
    ...(c.cashOnHand > 0
      ? [opt("own_cash", "Your own cash", c.cashYield, c.cashOnHand, `No borrowing · gives up the ${c.cashYield}% it earns now`)]
      : []),
  ].sort((a, b) => a.rate - b.rate);
}

/** The cheapest mix: each option in turn, cheapest first, until `need` is funded. */
export function cheapestMix(options: FundingOption[], need: number) {
  let left = need;
  const parts: { id: string; name: string; amount: number; cost: number }[] = [];
  for (const o of options) {
    if (left <= 0) break;
    const amount = o.capacity === null ? left : Math.min(left, o.capacity);
    if (amount <= 0) continue;
    parts.push({ id: o.id, name: o.name, amount, cost: (amount * o.rate) / 100 });
    left -= amount;
  }
  const cost = parts.reduce((a, p) => a + p.cost, 0);
  return { parts, cost, rate: need > 0 ? (cost / need) * 100 : 0 };
}
