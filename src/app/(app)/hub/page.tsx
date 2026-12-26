import { TabInputs } from "@/components/TabInputs";
import { requireSession } from "@/lib/auth";
import { productUrl, storeUrl } from "@/lib/brands";
import { ProductLink } from "@/components/ProductLink";
import Link from "next/link";
import { coverStatus, fmt1, fmtDelta, fmtInt, fmtMoney, fmtMoneyShort, fmtPct } from "@/lib/format";
import { valueAdded, type ValueAdded } from "@/lib/hub/value";
import { categoryTable, channelWeeks, topStyles } from "@/lib/trading/queries";
import { Thumb } from "@/components/ProductArt";
import { RegionSelect } from "@/components/RegionSelect";
import { PeriodSelect } from "@/components/PeriodSelect";
import { PERIODS, periodLabel, periodParams, resolvePeriod } from "@/lib/trading/period";
import { loadRegions } from "@/lib/merch/load";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Hub" };

const CHANNEL_NAMES: Record<string, string> = { pos: "Stores", online: "Online", wholesale: "Wholesale" };

export default async function HubPage({ searchParams }: { searchParams: Promise<{ region?: string; period?: string; from?: string; to?: string }> }) {
  const session = await requireSession();
  const sp = await searchParams;
  const regions = await loadRegions(session.brandId);
  const region = regions.find((r) => r.code === sp.region) ?? null;
  const period = resolvePeriod(sp);
  const [value, unordered, categories, styles, store] = await Promise.all([
    valueAdded(session.brandId),
    channelWeeks(session.brandId),
    categoryTable(session.brandId),
    topStyles(session.brandId, 20, region, period),
    storeUrl(session.brandId),
  ]);
  const channels = ["pos", "online", "wholesale"].flatMap((c) => unordered.filter((u) => u.channel === c));
  const total = channels.reduce((a, c) => ({ sales: a.sales + c.sales, prevSales: a.prevSales + c.prevSales }), { sales: 0, prevSales: 0 });
  const totalDelta = fmtDelta(total.sales, total.prevSales);
  const hasData = total.sales > 0 || categories.length > 0;
  // The last full week, Monday to Sunday, as the database counts it (UTC).
  const now = new Date();
  const thisMonday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  const day = (offset: number) =>
    new Date(thisMonday + offset * 86400000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Hub</h1>
        </div>
      </div>

      <ValueTiles value={value} />

      {!hasData && (
        <div className="notice">
          <strong>No sales yet.</strong> Connect Shopify in Settings.
        </div>
      )}

      <div className="section-head" style={{ marginTop: 48 }}>
        <h2 className="title">Last week</h2>
        <span className="label">
          {day(-7)} to {day(-1)} · against the week before
        </span>
      </div>
      <div className="tiles">
        <div className="tile">
          <div className="label">All channels</div>
          <div className="value">{fmtMoney(total.sales)}</div>
          <div className={`delta ${totalDelta.dir}`}>{totalDelta.text}</div>
        </div>
        {channels.map((c) => {
          const d = fmtDelta(c.sales, c.prevSales);
          return (
            <div className="tile" key={c.channel}>
              <div className="label">{CHANNEL_NAMES[c.channel] ?? c.channel}</div>
              <div className="value">{fmtMoney(c.sales)}</div>
              <div className={`delta ${d.dir}`}>
                {fmtInt(c.units)} units · {d.text}
              </div>
            </div>
          );
        })}
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="title">By category</h2>
          <span className="label">Cover and sell-through on 4 weeks</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th className="right">Sales last week</th>
                <th className="right">Units</th>
                <th className="right">{region ? "Stock there" : "Stock"}</th>
                <th className="right">Weeks of cover</th>
                <th className="right">Sell-through, 4 wks</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.category}>
                  <td>{c.category}</td>
                  <td className="right">{fmtMoney(c.sales)}</td>
                  <td className="right">{fmtInt(c.units)}</td>
                  <td className="right">{fmtInt(c.stock)}</td>
                  <td className="right">
                    <span className={`dot ${coverStatus(c.coverWeeks)}`} />
                    {c.coverWeeks === null ? "No sales" : fmt1(c.coverWeeks)}
                  </td>
                  <td className="right">{c.sellThrough === null ? "–" : fmtPct(c.sellThrough)}</td>
                </tr>
              ))}
              {categories.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    No categories yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section" id="best-sellers">
        <div className="section-head">
          <div className="head-title">
            <h2 className="title">Best sellers{region ? `, ${region.name}` : ""}</h2>
            <span className="label">{periodLabel(period)}</span>
          </div>
          <div className="head-controls">
            <span className="label">
              <span className="dot good" />4+ wks cover <span className="dot warn" style={{ marginLeft: 12 }} />2 to 4{" "}
              <span className="dot bad" style={{ marginLeft: 12 }} />
              under 2
            </span>
            <PeriodSelect
              key={`${period.code}-${period.from}-${period.to}`}
              periods={PERIODS}
              value={period.code}
              from={period.from}
              to={period.to}
              max={new Date().toISOString().slice(0, 10)}
              anchor="best-sellers"
              keep={region ? { region: region.code } : {}}
            />
            <RegionSelect regions={regions} value={region?.code ?? null} anchor="best-sellers" keep={periodParams(period)} />
          </div>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th className="right" style={{ width: 36 }}>#</th>
                <th>Style and colour</th>
                <th>Category</th>
                <th className="right">Units</th>
                <th className="right">Sales</th>
                <th className="right">{region ? "Stock there" : "Stock"}</th>
                <th className="right">Weeks of cover</th>
              </tr>
            </thead>
            <tbody>
              {styles.map((s, i) => (
                <tr key={s.label}>
                  <td className="right muted mono">{i + 1}</td>
                  <td>
                    <ProductLink url={productUrl(store, s.handle)} title={s.label} className="with-thumb">
                      <Thumb title={s.title} color={s.color} category={s.category} imageUrl={s.imageUrl} />
                      <span>{s.label}</span>
                    </ProductLink>
                  </td>
                  <td className="muted">{s.category}</td>
                  <td className="right">{fmtInt(s.units)}</td>
                  <td className="right">{fmtMoney(s.sales)}</td>
                  <td className="right">{fmtInt(s.stock)}</td>
                  <td className="right">
                    <span className={`dot ${coverStatus(s.coverWeeks)}`} />
                    {s.coverWeeks === null ? "–" : fmt1(s.coverWeeks)}
                  </td>
                </tr>
              ))}
              {styles.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    No sales{region ? ` in ${region.name}` : ""} from {periodLabel(period)}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <TabInputs tab="hub" />
      <TabAssumptions tab="trading" />
    </>
  );
}

/** Sure enough to call it a result: a gap this size would turn up by chance under 1 time in 20. */
const sure = (p: number | null) => p !== null && p < 0.05;

function ValueTiles({ value }: { value: ValueAdded }) {
  const { suppliers, customers, merchandising, planning } = value;
  const topMove = [...suppliers.categories].sort((a, b) => b.available - a.available).find((c) => c.available > 0);
  const listsSure = customers.lists.some((l) => sure(l.pValue));
  return (
    <section className="section" style={{ marginTop: 16 }}>
      <div className="section-head">
        <h2 className="title">What Operator added</h2>
      </div>
      <div className="tiles value-tiles">
        <Link href="/suppliers#choice" className="tile link-tile">
          <div className="label">Supplier savings</div>
          <div className="value">{suppliers.categories.length ? fmtMoneyShort(suppliers.saved) : "—"}</div>
          <div className="delta">
            {suppliers.categories.length
              ? `Last 12 months · ${fmtMoneyShort(suppliers.available)} more available`
              : "Needs two suppliers for one category"}
          </div>
          {topMove ? (
            <div className="delta">
              {topMove.category} to {topMove.cheapest.name}: {fmtMoneyShort(topMove.available)}
            </div>
          ) : null}
        </Link>
        <Link href="/marketing/outreach#results" className="tile link-tile">
          <div className="label">Customers kept</div>
          <div className="value">{customers.messaged ? fmtInt(Math.max(0, customers.kept)) : "—"}</div>
          <div className="delta">
            {customers.messaged ? `${fmtMoneyShort(customers.extraSales)} in sales · 6 months` : "Starts with the first list sent"}
          </div>
          {customers.messaged ? <div className="delta">{listsSure ? "Against the held-back group" : "Early read"}</div> : null}
        </Link>
        <Link href="/marketing/shoppers#test" className="tile link-tile">
          <div className="label">Merchandising</div>
          <div className="value">{merchandising.held.visits ? fmtMoneyShort(merchandising.extraSales) : "—"}</div>
          <div className="delta">
            {merchandising.held.visits
              ? `Extra sales, ${merchandising.days} days${
                  merchandising.rateLift !== null ? ` · ${merchandising.rateLift >= 0 ? "+" : ""}${fmtPct(merchandising.rateLift)} buying rate` : ""
                }`
              : "Needs site visits"}
          </div>
          {merchandising.held.visits ? <div className="delta">{sure(merchandising.pValue) ? "Against the held-back group" : "Early read"}</div> : null}
        </Link>
        <Link href="/allocation#moved" className="tile link-tile">
          <div className="label">Stock moved</div>
          <div className="value">{planning.sent ? fmtMoneyShort(planning.sales) : "—"}</div>
          <div className="delta">
            {planning.sent && planning.sellThrough !== null
              ? `Sold within 4 weeks · ${fmtPct(planning.sellThrough)} of ${fmtInt(planning.sent)} units`
              : "Starts with the first replenishment"}
          </div>
          {planning.sent ? <div className="delta">Last 12 weeks · {planning.runs} runs</div> : null}
        </Link>
      </div>
    </section>
  );
}
