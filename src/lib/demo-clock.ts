import { query, queryOne, withTransaction, type Queryable } from "./db";

/**
 * Keeps a demo brand current. Its made-up history is written as of one moment
 * (brands.demo_as_of). Once a full day has passed, every date in that history
 * moves forward by the whole days since, so "last week", "sold in 24 hours",
 * purchase orders due and customers' last orders all read as of today, and the
 * relations between them stay exactly as they were. Whole days keep the shape
 * of each day (stores sell in opening hours). Weekly stock snapshots move by
 * whole weeks, so they stay on Mondays.
 *
 * Rows made after demo_as_of (a run someone approved, a date someone moved)
 * belong to the person who made them and stay where they are.
 */
const DAY_MS = 24 * 3600 * 1000;

type Move = {
  table: string;
  /** timestamptz columns, moved by whole days */
  times?: string[];
  /** date columns, moved by whole days */
  dates?: string[];
  /** date columns that hold a Monday, moved by whole weeks */
  weeks?: string[];
  /** Only rows of the demo's own history: this column is at or before the old demo_as_of. */
  own?: string;
  /**
   * For a table whose unique key holds a moved column: what to do when a
   * moved row lands on a row that stays (one made after demo_as_of). An
   * UPDATE would trip the key on rows still waiting to move, so these rows
   * are taken out and put back in one statement instead.
   */
  onConflict?: string;
};

const ENGAGEMENT_SUM = ["impressions", "views", "adds", "purchases"]
  .map((c) => `${c} = engagement_buckets.${c} + excluded.${c}`)
  .join(", ");

const MOVES: Move[] = [
  { table: "orders", times: ["created_at", "cancelled_at"], own: "created_at" },
  {
    table: "engagement_buckets",
    times: ["hour"],
    own: "hour",
    onConflict: `on conflict (brand_id, product_id, color, coalesce(region_code, '*'), hour, source) do update set ${ENGAGEMENT_SUM}`,
  },
  { table: "visit_events", times: ["at"], own: "at" },
  { table: "shopper_visits", times: ["started_at", "last_at"], own: "started_at" },
  { table: "customer_values", times: ["first_order_at", "second_order_at", "last_order_at"] },
  { table: "ltv_models", times: ["as_of", "fitted_at"], own: "fitted_at" },
  { table: "audit_log", times: ["at"], own: "at" },
  { table: "allocation_lines", times: ["updated_at"], own: "updated_at" },
  { table: "allocation_runs", times: ["created_at", "approved_at"], own: "created_at" },
  { table: "actions", times: ["created_at", "updated_at"], own: "created_at" },
  { table: "merch_overrides", times: ["created_at", "ends_at"], own: "created_at" },
  { table: "products", times: ["created_at_shopify"] },
  {
    table: "purchase_orders",
    times: ["created_at", "updated_at"],
    dates: ["placed_at", "ex_factory_date", "expected_at", "shipped_at", "received_at"],
    own: "created_at",
  },
  { table: "wholesale_commitments", times: ["created_at"], dates: ["ship_start", "ship_end"], own: "created_at" },
  { table: "suppliers", times: ["created_at", "updated_at"], own: "created_at" },
  { table: "inventory_snapshots", weeks: ["week_start"], onConflict: "on conflict do nothing" },
  { table: "outreach_sends", dates: ["sent_on"], own: "sent_on", onConflict: "on conflict do nothing" },
];

async function columnsOf(table: string, client: Queryable) {
  const rows = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = current_schema() and table_name = $1 order by ordinal_position`,
    [table],
    client,
  );
  return rows.map((r) => r.column_name);
}

/** Whole weeks that a total of `days` moved rounds to. */
const weeksFor = (days: number) => Math.floor((days + 3) / 7);

/** Days the demo is behind `now`, in whole days. */
export function daysBehind(asOf: Date, now = new Date()) {
  return Math.max(0, Math.floor((now.getTime() - asOf.getTime()) / DAY_MS));
}

/**
 * Moves a demo brand's history forward to today. Returns the days moved (0
 * when it is already current, or the brand is not a demo). Safe to call from
 * many requests at once: the brand row is locked while it moves.
 */
export async function keepDemoCurrent(brandId: string, now = new Date(), db?: Queryable): Promise<number> {
  const run = async (client: Queryable) => {
    const brand = await queryOne<{ is_demo: boolean; demo_as_of: Date | null; demo_days_moved: number }>(
      `select is_demo, demo_as_of, demo_days_moved from brands where id = $1 for update`,
      [brandId],
      client,
    );
    if (!brand?.is_demo || !brand.demo_as_of) return 0;
    const days = daysBehind(brand.demo_as_of, now);
    if (days < 1) return 0;
    const weekDays = 7 * (weeksFor(brand.demo_days_moved + days) - weeksFor(brand.demo_days_moved));
    for (const move of MOVES) {
      // Number only the parameters this table uses: Postgres refuses unused ones.
      const params: unknown[] = [brandId];
      const param = (value: unknown) => `$${params.push(value)}`;
      const shifted = new Map<string, string>();
      if (move.times?.length || move.dates?.length) {
        const d = param(days);
        for (const c of move.times ?? []) shifted.set(c, `${c} + make_interval(days => ${d}::int)`);
        for (const c of move.dates ?? []) shifted.set(c, `${c} + ${d}::int`);
      }
      if (weekDays && move.weeks?.length) {
        const w = param(weekDays);
        for (const c of move.weeks) shifted.set(c, `${c} + ${w}::int`);
      }
      if (shifted.size === 0) continue;
      const own = move.own ? ` and ${move.own} <= ${param(brand.demo_as_of)}` : "";
      if (move.onConflict) {
        // Three statements, not one: an insert still sees the rows its own
        // statement deleted, and would count them as conflicts.
        const cols = await columnsOf(move.table, client);
        const list = cols.join(", ");
        const out = cols.map((c) => shifted.get(c) ?? c).join(", ");
        await query(`drop table if exists pg_temp.demo_move`, [], client);
        await query(`create temp table demo_move (like ${move.table})`, [], client);
        await query(
          `insert into pg_temp.demo_move (${list}) select ${out} from ${move.table} where brand_id = $1${own}`,
          params,
          client,
        );
        await query(
          `delete from ${move.table} where brand_id = $1${move.own ? ` and ${move.own} <= $2` : ""}`,
          move.own ? [brandId, brand.demo_as_of] : [brandId],
          client,
        );
        await query(
          `insert into ${move.table} (${list}) select ${list} from pg_temp.demo_move ${move.onConflict}`,
          [],
          client,
        );
        await query(`drop table pg_temp.demo_move`, [], client);
      } else {
        const sets = [...shifted].map(([c, e]) => `${c} = ${e}`);
        await query(`update ${move.table} set ${sets.join(", ")} where brand_id = $1${own}`, params, client);
      }
    }
    await query(
      `update brands set demo_as_of = demo_as_of + make_interval(days => $2::int), demo_days_moved = demo_days_moved + $2::int where id = $1`,
      [brandId, days],
      client,
    );
    return days;
  };
  if (db) return run(db);
  return withTransaction(run);
}

/** Every demo brand, moved to today. For the nightly job. */
export async function keepAllDemosCurrent(now = new Date()) {
  const brands = await query<{ id: string }>(`select id from brands where is_demo and demo_as_of is not null`);
  let moved = 0;
  for (const b of brands) moved += await keepDemoCurrent(b.id, now);
  return moved;
}
