import { requireSession } from "@/lib/auth";
import { coverStatus, fmt1, fmtDelta, fmtInt, fmtMoney, fmtPct } from "@/lib/format";
import { categoryTable, channelWeeks, topStyles } from "@/lib/trading/queries";
import { Thumb } from "@/components/ProductArt";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Trading" };

const CHANNEL_NAMES: Record<string, string> = { pos: "Stores", online: "Online", wholesale: "Wholesale" };

export default async function TradingPage() {
  const session = await requireSession();
  const [unordered, categories, styles] = await Promise.all([
    channelWeeks(session.brandId),
    categoryTable(session.brandId),
    topStyles(session.brandId),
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
          <h1 className="display">Last week</h1>
          <p className="subtitle">
            Net sales by channel for the last full week, {day(-7)} to {day(-1)}, against the week before ({day(-14)} to {day(-8)}).
          </p>
        </div>
      </div>

      {!hasData && (
        <div className="notice">
          <strong>No trading data yet.</strong> Connect Shopify in Settings and the first sync fills this page.
        </div>
      )}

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
          <span className="label">Cover and sell-through use the last four weeks</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th className="right">Sales last week</th>
                <th className="right">Units</th>
                <th className="right">Stock</th>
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

      <section className="section">
        <div className="section-head">
          <h2 className="title">Best sellers</h2>
          <span className="label">
            <span className="dot good" />4+ wks cover <span className="dot warn" style={{ marginLeft: 12 }} />2 to 4{" "}
            <span className="dot bad" style={{ marginLeft: 12 }} />
            under 2
          </span>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>Style and colour</th>
                <th>Category</th>
                <th className="right">Units last week</th>
                <th className="right">Sales</th>
                <th className="right">Stock</th>
                <th className="right">Weeks of cover</th>
              </tr>
            </thead>
            <tbody>
              {styles.map((s) => (
                <tr key={s.label}>
                  <td>
                    <div className="with-thumb">
                      <Thumb title={s.title} color={s.color} category={s.category} imageUrl={s.imageUrl} />
                      <span>{s.label}</span>
                    </div>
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
                  <td colSpan={6} className="empty">
                    No sales in the last four weeks.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <TabAssumptions tab="trading" />
    </>
  );
}
