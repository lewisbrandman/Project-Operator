import Link from "next/link";
import { FinanceScenarios } from "@/components/scenarios/ScenarioSection";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtDelta, fmtInt, fmtMoney, fmtPct, fmtCover } from "@/lib/format";
import { categoryMoney, loadFinancePolicy, periodByChannel, supplierPayments } from "@/lib/finance/queries";
import { loadScenario } from "@/lib/scenarios/load";
import { runCases } from "@/lib/scenarios/model";
import { saveFinanceRules } from "./actions";

export const metadata = { title: "Finance" };

const CHANNELS = [
  { key: "pos", label: "Stores" },
  { key: "online", label: "Online" },
  { key: "wholesale", label: "Wholesale" },
];
const PERIODS = [4, 13, 26];
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthLabel = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ weeks?: string }> }) {
  const session = await requireSession();
  const sp = await searchParams;
  const weeks = PERIODS.includes(Number(sp.weeks)) ? Number(sp.weeks) : 4;
  const policy = await loadFinancePolicy(session.brandId);
  const [channels, categories, payments, scenario] = await Promise.all([
    periodByChannel(session.brandId, weeks),
    categoryMoney(session.brandId, policy),
    supplierPayments(session.brandId),
    loadScenario(session.brandId),
  ]);
  // Open to buy follows the base case everyone has agreed, so it looks ahead rather than repeating the last four weeks.
  const cases = runCases(scenario.input, scenario.assumptions);
  const checks = scenario.input.seasonChecks ?? [];
  const fmtSignedPct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
  const H = scenario.input.future.length;

  const total = channels.reduce(
    (a, c) => ({ sales: a.sales + c.sales, cogs: a.cogs + c.cogs, full: a.full + c.fullPrice, prev: a.prev + c.prevSales, prevCogs: a.prevCogs + c.prevCogs, units: a.units + c.units }),
    { sales: 0, cogs: 0, full: 0, prev: 0, prevCogs: 0, units: 0 },
  );
  const gm = total.sales - total.cogs;
  const gmPct = total.sales ? gm / total.sales : null;
  const prevGmPct = total.prev ? (total.prev - total.prevCogs) / total.prev : null;
  const salesDelta = fmtDelta(total.sales, total.prev);
  const otb = cases.base.otb.filter((r) => r.weeklyCogs > 0 || r.stockCost > 0 || r.onOrderCost > 0);
  const stock = categories.reduce((a, c) => ({ cost: a.cost + c.stockCost, retail: a.retail + c.stockRetail, units: a.units + c.stockUnits }), { cost: 0, retail: 0, units: 0 });
  const onOrder = categories.reduce((a, c) => a + c.onOrderCost, 0);
  const otbTotal = cases.base.totals.openToBuy;
  const overTotal = cases.base.totals.overBought;
  const cogs13 = categories.reduce((a, c) => a + c.cogs13w, 0);
  const turn = stock.cost > 0 ? (cogs13 * 4) / stock.cost : null;

  // Cash: what falls due, month by month.
  const today = new Date();
  const todayKey = today.toISOString().slice(0, 10);
  const upcoming = payments.filter((p) => p.due.toISOString().slice(0, 10) >= todayKey).sort((a, b) => a.due.getTime() - b.due.getTime());
  const months = new Map<string, { deposits: number; balances: number }>();
  for (const p of upcoming) {
    const k = monthKey(p.due);
    const m = months.get(k) ?? { deposits: 0, balances: 0 };
    m[p.kind === "deposit" ? "deposits" : "balances"] += p.amount;
    months.set(k, m);
  }
  const monthRows = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, 6);
  const maxMonth = Math.max(1, ...monthRows.map(([, m]) => m.deposits + m.balances));
  const next60 = upcoming.filter((p) => p.due.getTime() - today.getTime() <= 60 * 86_400_000);

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">The numbers</h1>
          <p className="subtitle">
            Sales, margin, stock and cash in one place, from every Shopify sale and every purchase order. Cost is each product&apos;s unit
            cost in Shopify.
          </p>
        </div>
        <div className="segmented" role="tablist" aria-label="Period">
          {PERIODS.map((w) => (
            <Link key={w} href={`/finance?weeks=${w}`} className={w === weeks ? "on" : ""}>
              {w} weeks
            </Link>
          ))}
        </div>
      </div>

      <div className="tiles three">
        <div className="tile">
          <div className="label">Net sales, last {weeks} weeks</div>
          <div className="value">{fmtMoney(total.sales)}</div>
          <div className={`delta ${salesDelta.dir}`}>{salesDelta.text.replace("prior week", `the ${weeks} weeks before`)}</div>
        </div>
        <div className="tile">
          <div className="label">Gross margin</div>
          <div className="value">{gmPct === null ? "—" : fmtPct(gmPct)}</div>
          <div className="delta">
            {fmtMoney(gm)}
            {prevGmPct !== null && gmPct !== null ? ` · ${gmPct >= prevGmPct ? "+" : ""}${fmt1((gmPct - prevGmPct) * 100)} pts` : ""}
          </div>
        </div>
        <div className="tile">
          <div className="label">Stock at cost</div>
          <div className="value">{fmtMoney(stock.cost)}</div>
          <div className="delta">
            {fmtMoney(stock.retail)} at retail · {fmtInt(stock.units)} units
          </div>
        </div>
        <div className="tile">
          <div className="label">On order at cost</div>
          <div className="value">{fmtMoney(onOrder)}</div>
          <div className="delta">Due within {policy.horizonWeeks} weeks</div>
        </div>
        <div className="tile">
          <div className="label">
            <span className={`dot ${overTotal > otbTotal ? "warn" : "good"}`} />
            Open to buy
          </div>
          <div className="value">{fmtMoney(otbTotal)}</div>
          <div className="delta">
            Base case, next {H} weeks · worst {fmtMoney(cases.worst.totals.openToBuy)}, best {fmtMoney(cases.best.totals.openToBuy)}
          </div>
        </div>
        <div className="tile">
          <div className="label">Stock turn</div>
          <div className="value">{turn === null ? "—" : `${fmt1(turn)}×`}</div>
          <div className="delta">A year, from the last 13 weeks of cost of sales</div>
        </div>
      </div>

      <section className="section" id="cases">
        <div className="section-head">
          <div>
            <h2 className="title">Next {H} weeks: best, base and worst case</h2>
            <p className="subtitle">
              The base case starts from the same weeks last year, grown at this year&apos;s pace, then moves with what every tab
              measures: stock in stores, online conversion, discounts, customers coming back and suppliers&apos; deliveries. Worst
              and best come from past seasons: each assumption moves as far as its worst and best of the last four seasons were from
              their average, all at once. The hatched band is the range between them.
            </p>
          </div>
          <span className="label">Hover a week for its figures</span>
        </div>
        <FinanceScenarios />
        {checks.length > 0 && (
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Past season, first {H} weeks</th>
                    <th className="right">The base case would have said</th>
                    <th className="right">What sold</th>
                    <th className="right">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {checks.map((c) => {
                    const diff = c.actual / c.forecast - 1;
                    return (
                      <tr key={c.season}>
                        <td>{c.season}</td>
                        <td className="right">{fmtMoney(c.forecast)}</td>
                        <td className="right">{fmtMoney(c.actual)}</td>
                        <td className={`right ${Math.abs(diff) > 0.1 ? "late" : ""}`}>
                          {diff >= 0 ? "+" : ""}
                          {(diff * 100).toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted small-text" style={{ padding: "10px 16px 14px", margin: 0 }}>
              The base case&apos;s method, run as it would have been at the start of each past season, against what sold. It is the
              check on the base line: over these seasons, sales landed between {fmtSignedPct(Math.min(...checks.map((c) => c.actual / c.forecast - 1)))} and{" "}
              {fmtSignedPct(Math.max(...checks.map((c) => c.actual / c.forecast - 1)))} of it. This season&apos;s band runs from{" "}
              {fmtSignedPct(cases.worst.totals.sales / cases.base.totals.sales - 1)} to {fmtSignedPct(cases.best.totals.sales / cases.base.totals.sales - 1)}.
            </p>
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">By channel</h2>
          <span className="label">Last {weeks} weeks against the {weeks} before</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Channel</th>
                <th className="right">Net sales</th>
                <th className="right">Change</th>
                <th className="right">Units</th>
                <th className="right">Average price</th>
                <th className="right">Gross margin</th>
                <th className="right" title="How far below full price the units sold, on average">
                  Discount
                </th>
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => {
                const d = fmtDelta(c.sales, c.prevSales);
                return (
                  <tr key={c.channel}>
                    <td>{CHANNELS.find((x) => x.key === c.channel)?.label ?? c.channel}</td>
                    <td className="right">{fmtMoney(c.sales)}</td>
                    <td className={`right delta ${d.dir}`}>{c.prevSales ? d.text.replace(" on prior week", "") : "—"}</td>
                    <td className="right">{fmtInt(c.units)}</td>
                    <td className="right">{c.units ? fmtMoney(c.sales / c.units) : "—"}</td>
                    <td className="right">{c.sales ? fmtPct((c.sales - c.cogs) / c.sales) : "—"}</td>
                    <td className="right">{c.fullPrice ? fmtPct(1 - c.sales / c.fullPrice) : "—"}</td>
                  </tr>
                );
              })}
              <tr className="group-row">
                <td>All channels</td>
                <td className="right">{fmtMoney(total.sales)}</td>
                <td className={`right delta ${salesDelta.dir}`}>{total.prev ? salesDelta.text.replace(" on prior week", "") : "—"}</td>
                <td className="right">{fmtInt(total.units)}</td>
                <td className="right">{total.units ? fmtMoney(total.sales / total.units) : "—"}</td>
                <td className="right">{gmPct === null ? "—" : fmtPct(gmPct)}</td>
                <td className="right">{total.full ? fmtPct(1 - total.sales / total.full) : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">Open to buy</h2>
            <p className="subtitle">
              At cost, by category: what can still be bought to finish the next {H} weeks with {policy.targetCoverWeeks} weeks of stock,
              if the base case sells. Stock on order counts when it should land, after the base case&apos;s days late.
            </p>
          </div>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th className="right">Sales, 4 wks</th>
                <th className="right">Margin</th>
                <th className="right">Stock at cost</th>
                <th className="right">On order</th>
                <th className="right">Cover</th>
                <th className="right">Will sell, {policy.horizonWeeks} wks</th>
                <th className="right">Open to buy</th>
              </tr>
            </thead>
            <tbody>
              {otb.map((r) => {
                const c = categories.find((x) => x.category === r.category) ?? { sales4w: 0, cogs4w: 0 };
                return (
                  <tr key={r.category}>
                    <td>{r.category}</td>
                    <td className="right">{fmtMoney(c.sales4w)}</td>
                    <td className="right">{c.sales4w ? fmtPct((c.sales4w - c.cogs4w) / c.sales4w) : "—"}</td>
                    <td className="right">{fmtMoney(r.stockCost)}</td>
                    <td className="right">{r.onOrderCost ? fmtMoney(r.onOrderCost) : "—"}</td>
                    <td className="right nowrap">{r.coverWeeks === null ? <span className="muted">No sales</span> : fmtCover(r.coverWeeks)}</td>
                    <td className="right">{fmtMoney(r.plannedCogs)}</td>
                    <td className="right nowrap">
                      {r.openToBuy > 0 ? (
                        <strong>{fmtMoney(r.openToBuy)}</strong>
                      ) : (
                        <span className="soon-text">{fmtMoney(r.overBy)} over</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="two-col section">
        <section>
          <div className="section-head">
            <h2 className="title">Cash out to suppliers</h2>
            <span className="label">From each supplier&apos;s deposit and balance terms</span>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="right">Deposits</th>
                  <th className="right">Balances</th>
                  <th className="right">Total</th>
                </tr>
              </thead>
              <tbody>
                {monthRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty">
                      Nothing due. Purchase orders appear here once placed.
                    </td>
                  </tr>
                )}
                {monthRows.map(([k, m]) => (
                  <tr key={k}>
                    <td>
                      {monthLabel(k)}
                      <div className="money-bar">
                        <span style={{ width: `${((m.deposits + m.balances) / maxMonth) * 100}%` }} />
                      </div>
                    </td>
                    <td className="right">{m.deposits ? fmtMoney(m.deposits) : "—"}</td>
                    <td className="right">{m.balances ? fmtMoney(m.balances) : "—"}</td>
                    <td className="right">
                      <strong>{fmtMoney(m.deposits + m.balances)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <div className="section-head">
            <h2 className="title">Next 60 days</h2>
            <span className="label">{next60.length} payments</span>
          </div>
          <div className="panel activity">
            {next60.length === 0 && <div className="empty">No supplier payments due.</div>}
            {next60.map((p) => (
              <div className="activity-row" key={`${p.poId}-${p.kind}`}>
                <span className={`dot ${p.due.getTime() - today.getTime() < 14 * 86_400_000 ? "warn" : ""}`} />
                <div>
                  <div>
                    {fmtMoney(p.amount)} <span className="muted">· {p.kind} on {p.number}</span>
                  </div>
                  <div className="label">
                    {p.supplier} · due {fmtDay(p.due)}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <details className="panel form-panel section">
            <summary>
              <span className="title">Rules</span>
              <span className="label">Open-to-buy</span>
            </summary>
            <form action={saveFinanceRules} className="form-panel" style={{ padding: 0 }}>
              <div className="form-grid">
                <label className="field">
                  <span className="label">Stock to end with, weeks</span>
                  <input type="number" name="targetCoverWeeks" defaultValue={policy.targetCoverWeeks} min={1} max={52} />
                </label>
                <label className="field">
                  <span className="label">Look ahead, weeks</span>
                  <input type="number" name="horizonWeeks" defaultValue={policy.horizonWeeks} min={1} max={52} />
                </label>
              </div>
              <button className="btn small" type="submit" disabled={session.role === "member"}>
                Save rules
              </button>
            </form>
          </details>
        </section>
      </div>
    </>
  );
}
