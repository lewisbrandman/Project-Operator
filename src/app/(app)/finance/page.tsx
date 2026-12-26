import { TabInputs } from "@/components/TabInputs";
import Link from "next/link";
import { FinanceScenarios } from "@/components/scenarios/ScenarioSection";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtDelta, fmtInt, fmtMoney, fmtMoneyShort, fmtPct, fmtCover } from "@/lib/format";
import { capitalTiedUp, cheapestMix, cogsBySupplier, fundingOptions, loadCapitalSettings, type CapitalSettings } from "@/lib/finance/capital";
import { valueAdded } from "@/lib/hub/value";
import { categoryMoney, loadFinancePolicy, periodByChannel, supplierPayments } from "@/lib/finance/queries";
import { loadScenario } from "@/lib/scenarios/load";
import { runCases } from "@/lib/scenarios/model";
import { saveCapitalRules, saveFinanceRules } from "./actions";
import { lendersFor } from "@/lib/directory";
import { Lenders } from "./Lenders";
import { WhatOthersPay } from "./WhatOthersPay";
import { WithoutBorrowing } from "./WithoutBorrowing";

export const metadata = { title: "Finance" };

const CHANNELS = [
  { key: "pos", label: "Stores" },
  { key: "online", label: "Online" },
  { key: "wholesale", label: "Wholesale" },
];
const PERIODS = [4, 13, 26];
const CAPITAL_FIELDS: [keyof CapitalSettings, string, number][] = [
  ["sofr", "SOFR, %", 0.01],
  ["ablSpread", "ABL spread over SOFR, %", 0.05],
  ["ablLimit", "ABL limit, $ (0: the borrowing base)", 1000],
  ["inventoryAdvance", "ABL advance on stock, %", 1],
  ["receivablesAdvance", "Advance on receivables, %", 1],
  ["unusedFee", "Fee on the unused limit, %", 0.025],
  ["nonBankAblSpread", "Non-bank ABL spread, %", 0.05],
  ["nonBankInventoryAdvance", "Non-bank advance on stock, %", 1],
  ["privateCreditSpread", "Private credit spread, %", 0.05],
  ["revenueBasedRate", "Revenue-based financing, % a year", 0.5],
  ["equityCost", "Cost of equity, % a year", 0.5],
  ["receivableDays", "Wholesale accounts pay in, days", 1],
  ["extraSupplierDays", "Extra days asked of suppliers", 1],
  ["marketingMonthly", "Marketing spend a month, $", 100],
  ["cashOnHand", "Cash on hand for stock, $", 1000],
  ["cashYield", "What that cash earns, % a year", 0.05],
];
/** Gross margin a year per dollar of stock at cost; below this reads as weak. */
const hurdle = 2;
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthLabel = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ weeks?: string }> }) {
  const session = await requireSession();
  const sp = await searchParams;
  const weeks = PERIODS.includes(Number(sp.weeks)) ? Number(sp.weeks) : 4;
  const policy = await loadFinancePolicy(session.brandId);
  const capital = await loadCapitalSettings(session.brandId);
  const [channels, categories, payments, scenario, tied, bySupplier, value, lenders] = await Promise.all([
    periodByChannel(session.brandId, weeks),
    categoryMoney(session.brandId, policy),
    supplierPayments(session.brandId),
    loadScenario(session.brandId),
    capitalTiedUp(session.brandId, capital.receivableDays),
    cogsBySupplier(session.brandId, weeks),
    valueAdded(session.brandId),
    lendersFor(session.brandId),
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

  // Capital: what is tied up now and at the base case's peak, and what funding it costs.
  const tiedNow = stock.cost + tied.receivables + tied.deposits;
  const peak = tiedNow - stock.cost + Math.max(stock.cost, ...cases.base.weeks.map((w) => w.stockCost));
  const options = fundingOptions(capital, { inventory: stock.cost, receivables: tied.receivables, annualCogs: tied.cogs13 * 4 }, peak);
  const abl = options.find((o) => o.id === "abl");
  const mix = cheapestMix(options, peak);
  // The line item: lenders only, ABL first; new supplier terms and equity are options, not today's cost.
  const capitalCost = (cheapestMix(options.filter((o) => o.id !== "supplier_terms" && o.id !== "equity" && o.id !== "own_cash"), tiedNow).cost * weeks) / 52;
  const cashCovers = capital.cashOnHand > 0 && capital.cashOnHand >= peak;
  const marketing = (capital.marketingMonthly * 12 * weeks) / 52;
  const fromOperator = {
    suppliers: (value.suppliers.saved * weeks) / 52,
    customers: ((value.customers.extraSales * (gmPct ?? 0)) * weeks) / 26,
    merchandising: ((value.merchandising.extraSales * (gmPct ?? 0)) * weeks * 7) / value.merchandising.days,
  };
  const returns = categories
    .map((c) => {
      const marginYear = (c.sales4w - c.cogs4w) * 13;
      const weeklyCogs = c.cogs13w / 13;
      return {
        category: c.category,
        stockCost: c.stockCost,
        marginYear,
        gmroi: c.stockCost > 0 ? marginYear / c.stockCost : null,
        excess: c.stockCost - policy.targetCoverWeeks * weeklyCogs,
      };
    })
    .filter((r) => r.stockCost > 0)
    .sort((a, b) => (a.gmroi ?? 0) - (b.gmroi ?? 0));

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
          <div className="delta">A year, on the last 13 weeks</div>
        </div>
      </div>

      <section className="section" id="cases">
        <div className="section-head">
          <div>
            <h2 className="title">Next {H} weeks: best, base and worst case</h2>
          </div>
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
              Past seasons landed {fmtSignedPct(Math.min(...checks.map((c) => c.actual / c.forecast - 1)))} to{" "}
              {fmtSignedPct(Math.max(...checks.map((c) => c.actual / c.forecast - 1)))} of the base · this season&apos;s band{" "}
              {fmtSignedPct(cases.worst.totals.sales / cases.base.totals.sales - 1)} to {fmtSignedPct(cases.best.totals.sales / cases.base.totals.sales - 1)}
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

      <section className="section" id="line-items">
        <div className="section-head">
          <h2 className="title">Line items</h2>
          <span className="label">Last {weeks} weeks</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <tbody>
              <tr className="group-row">
                <td>Net sales</td>
                <td className="right">{fmtMoney(total.sales)}</td>
                <td className="right muted">100%</td>
              </tr>
              {channels.map((c) => (
                <tr key={c.channel} className="sub-row">
                  <td className="muted">{CHANNELS.find((x) => x.key === c.channel)?.label ?? c.channel}</td>
                  <td className="right">{fmtMoney(c.sales)}</td>
                  <td className="right muted">{total.sales ? fmtPct(c.sales / total.sales) : "—"}</td>
                </tr>
              ))}
              <tr className="group-row">
                <td>Cost of goods</td>
                <td className="right">−{fmtMoney(total.cogs)}</td>
                <td className="right muted">{total.sales ? fmtPct(total.cogs / total.sales) : "—"}</td>
              </tr>
              {bySupplier.map((s) => (
                <tr key={s.supplier ?? "none"} className="sub-row">
                  <td className="muted">{s.supplier ?? "No supplier set"}</td>
                  <td className="right">−{fmtMoney(s.cogs)}</td>
                  <td className="right muted">{total.sales ? fmtPct(s.cogs / total.sales) : "—"}</td>
                </tr>
              ))}
              <tr className="group-row">
                <td>Gross margin</td>
                <td className="right">{fmtMoney(gm)}</td>
                <td className="right muted">{gmPct === null ? "—" : fmtPct(gmPct)}</td>
              </tr>
              <tr className="sub-row">
                <td className="muted">Marketing spend</td>
                <td className="right">{capital.marketingMonthly > 0 ? `−${fmtMoney(marketing)}` : <a href="#capital-rules">Add it</a>}</td>
                <td className="right muted">{capital.marketingMonthly > 0 && total.sales ? fmtPct(marketing / total.sales) : ""}</td>
              </tr>
              <tr className="sub-row">
                <td className="muted">Cost of capital, ABL first</td>
                <td className="right">−{fmtMoney(capitalCost)}</td>
                <td className="right muted">{total.sales ? fmtPct(capitalCost / total.sales) : "—"}</td>
              </tr>
              <tr className="group-row">
                <td>Contribution</td>
                <td className="right">{fmtMoney(gm - marketing - capitalCost)}</td>
                <td className="right muted">{total.sales ? fmtPct((gm - marketing - capitalCost) / total.sales) : "—"}</td>
              </tr>
              <tr className="sub-row">
                <td className="muted">Of which from Operator: supplier savings</td>
                <td className="right">{fmtMoney(fromOperator.suppliers)}</td>
                <td />
              </tr>
              <tr className="sub-row">
                <td className="muted">Of which from Operator: margin on customers kept</td>
                <td className="right">{fmtMoney(fromOperator.customers)}</td>
                <td />
              </tr>
              <tr className="sub-row">
                <td className="muted">Of which from Operator: margin on merchandising</td>
                <td className="right">{fmtMoney(fromOperator.merchandising)}</td>
                <td />
              </tr>
              <tr className="sub-row">
                <td className="muted">Discounts given, already out of net sales</td>
                <td className="right">{fmtMoney(Math.max(0, total.full - total.sales))}</td>
                <td className="right muted">{total.full ? fmtPct(1 - total.sales / total.full) : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="section" id="capital">
        <div className="section-head">
          <h2 className="title">Capital</h2>
          <span className="label">SOFR {capital.sofr.toFixed(2)}%</span>
        </div>
        <div className="tiles">
          <div className="tile">
            <div className="label">Tied up now</div>
            <div className="value">{fmtMoneyShort(tiedNow)}</div>
            <div className="delta">
              Stock {fmtMoneyShort(stock.cost)} · receivables {fmtMoneyShort(tied.receivables)} · deposits {fmtMoneyShort(tied.deposits)}
            </div>
          </div>
          <div className="tile">
            <div className="label">Peak, next {H} weeks</div>
            <div className="value">{fmtMoneyShort(peak)}</div>
            <div className="delta">Base case · balances due {fmtMoneyShort(tied.balances)}</div>
          </div>
          <div className="tile">
            <div className="label">ABL can lend</div>
            <div className="value">{fmtMoneyShort(abl?.capacity ?? 0)}</div>
            <div className="delta">{abl && peak > (abl.capacity ?? 0) ? `${fmtMoneyShort(peak - (abl.capacity ?? 0))} short at the peak` : "Covers the peak"}</div>
          </div>
          <div className="tile">
            <div className="label">Cost a year, cheapest mix</div>
            <div className="value">{fmtMoneyShort(mix.cost)}</div>
            <div className="delta">{mix.rate.toFixed(1)}% on the peak · ABL alone {abl ? `${abl.rate.toFixed(1)}%` : "—"}</div>
          </div>
        </div>

        {cashCovers && (
          <div className="notice good" style={{ marginTop: 16 }}>
            <strong>No borrowing needed.</strong> Your {fmtMoneyShort(capital.cashOnHand)} in cash covers the {fmtMoneyShort(peak)} peak.
          </div>
        )}
        <div style={{ display: "grid", gap: 16, marginTop: 16 }}>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ways to fund the peak</th>
                  <th className="right">Rate</th>
                  <th className="right">Can fund</th>
                  <th className="right">Cost a year</th>
                </tr>
              </thead>
              <tbody>
                {options.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <strong>{o.name}</strong>
                      <div className="reason">{o.terms}</div>
                    </td>
                    <td className="right">{o.rate.toFixed(1)}%</td>
                    <td className="right">{o.capacity === null ? "All of it" : fmtMoneyShort(o.capacity)}</td>
                    <td className="right">
                      {fmtMoneyShort(o.cost)}
                      {o.funds < peak ? <div className="reason">on {fmtMoneyShort(o.funds)}</div> : null}
                    </td>
                  </tr>
                ))}
                {capital.cashOnHand <= 0 && (
                  <tr>
                    <td>
                      <strong>Your own cash</strong>
                      <div className="reason">No borrowing · for brands with enough free cash</div>
                    </td>
                    <td className="right muted">—</td>
                    <td className="right" colSpan={2}>
                      <a href="#capital-rules">Add your cash</a>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <WithoutBorrowing />
          <WhatOthersPay />
          <Lenders lenders={lenders.list} country={lenders.country} />
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Return on stock</th>
                  <th className="right">Stock at cost</th>
                  <th className="right">Margin a year</th>
                  <th className="right" title="Gross margin a year for each dollar of stock at cost">
                    Return
                  </th>
                  <th className="right" title="Stock at cost beyond the cover Open to buy aims for">
                    Beyond target cover
                  </th>
                </tr>
              </thead>
              <tbody>
                {returns.map((r) => (
                  <tr key={r.category}>
                    <td>{r.category}</td>
                    <td className="right">{fmtMoneyShort(r.stockCost)}</td>
                    <td className="right">{fmtMoneyShort(r.marginYear)}</td>
                    <td className={`right${r.gmroi !== null && r.gmroi < hurdle ? " late" : ""}`}>{r.gmroi === null ? "—" : `${fmt1(r.gmroi)}×`}</td>
                    <td className="right">{r.excess > 0 ? fmtMoneyShort(r.excess) : "—"}</td>
                  </tr>
                ))}
                <tr className="group-row">
                  <td>All</td>
                  <td className="right">{fmtMoneyShort(stock.cost)}</td>
                  <td className="right">{fmtMoneyShort(returns.reduce((a, r) => a + r.marginYear, 0))}</td>
                  <td className="right">{stock.cost ? `${fmt1(returns.reduce((a, r) => a + r.marginYear, 0) / stock.cost)}×` : "—"}</td>
                  <td className="right">{fmtMoneyShort(returns.reduce((a, r) => a + Math.max(0, r.excess), 0))}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <details className="panel form-panel section" id="capital-rules">
          <summary>
            <span className="title">Rates and costs</span>
            <span className="label">Replace with your own quotes</span>
          </summary>
          <form action={saveCapitalRules} className="form-panel" style={{ padding: 0 }}>
            <div className="form-grid">
              {CAPITAL_FIELDS.map(([key, label, step]) => (
                <label className="field" key={key}>
                  <span className="label">{label}</span>
                  <input type="number" name={key} defaultValue={capital[key]} step={step} min={0} />
                </label>
              ))}
            </div>
            <button className="btn small" type="submit" disabled={session.role === "member"}>
              Save
            </button>
          </form>
        </details>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">Open to buy</h2>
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
      <TabInputs tab="finance" />
    </>
  );
}
