import { Thumb } from "@/components/ProductArt";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtInt, fmtMoney, fmtPct } from "@/lib/format";
import { FRONT_DOOR, LISTS, PROTECT, SEGMENT_TEXT, secondOrderSchedule } from "@/lib/marketing/customers";
import { customerTotals, type FrontDoorRow as FrontDoorRowData, frontDoors, listSummaries, loadModel, secondOrderPicksSummary, segmentSummary } from "@/lib/marketing/queries";
import { regionName } from "@/lib/merch/regions";
import { customersKept } from "@/lib/hub/value";
import { MarketingViews } from "../MarketingViews";

export const metadata = { title: "Outreach" };

const fmtDay = (d: Date) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const times = (v: number) => `×${v.toFixed(2)}`;

const CALL_TAG = {
  front_door: { label: "First buyers come back", tone: "good" },
  weak_front_door: { label: "First buyers rarely come back", tone: "warn" },
  too_few: { label: "Too few to judge", tone: "quiet" },
  usual: null,
} as const;

export default async function OutreachPage() {
  const session = await requireSession();
  const model = await loadModel(session.brandId);

  if (!model) {
    return (
      <>
        <div className="section-head">
          <div>
            <h1 className="display">Outreach</h1>
          </div>
          <MarketingViews on="outreach" />
        </div>
        <div className="panel empty">
          Not enough customers yet. Scores appear once at least 50 customers have orders with a Shopify customer attached; the next sync
          tries again.
        </div>
      </>
    );
  }

  const [totals, segments, picks, doors, lists, results] = await Promise.all([
    customerTotals(session.brandId),
    segmentSummary(session.brandId),
    secondOrderPicksSummary(session.brandId),
    frontDoors(session.brandId),
    listSummaries(session.brandId),
    customersKept(session.brandId),
  ]);
  const schedule = secondOrderSchedule(model.notes.secondOrder);
  const secondOrder = lists.find((l) => l.id === "second_order")!;
  const protect = lists.find((l) => l.id === "protect_full_price")!;
  const { bgnbd: bg, gammaGamma: gg, notes } = model;
  const weeksBetween = bg.alpha / bg.r;
  const stopShare = bg.a / (bg.a + bg.b);
  const meanOrder = gg ? (gg.p * gg.gamma) / (gg.q - 1) : null;
  const posCoverage = notes.coverage.pos;
  const judged = doors.filter((d) => d.call !== "too_few").sort((p, q) => q.lift - p.lift);
  // The table leads with the strongest and the weakest; the middle and the thin ones wait behind "all".
  const shown = new Set([...judged.slice(0, 8), ...judged.slice(-4), ...judged.filter((d) => d.call === "weak_front_door")].map((d) => d.family));
  const top = judged.filter((d) => shown.has(d.family) && judged.indexOf(d) < judged.length - 4 && d.call !== "weak_front_door");
  const bottom = judged.filter((d) => shown.has(d.family) && !top.includes(d));
  const hidden = doors.length - shown.size;

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Outreach</h1>
        </div>
        <div style={{ textAlign: "right" }}>
          <MarketingViews on="outreach" />
          <div className="label" style={{ marginTop: 10 }}>
            Scored {fmtDay(model.fittedAt)} · {fmtInt(model.customers)} customers
          </div>
        </div>
      </div>

      <div className="tiles three">
        <div className="tile">
          <div className="label">Customers</div>
          <div className="value">{fmtInt(totals.customers)}</div>
          <div className="delta">{totals.customers ? fmtPct(totals.repeat / totals.customers) : "—"} have ordered more than once</div>
        </div>
        <div className="tile">
          <div className="label">Predicted net sales, next 52 weeks</div>
          <div className="value">{fmtMoney(totals.value)}</div>
          <div className="delta">From customers already on file, before any new ones</div>
        </div>
        <div className="tile">
          <div className="label">Best tenth of customers</div>
          <div className="value">{totals.value ? fmtPct(totals.topValue / totals.value) : "—"}</div>
          <div className="delta">of predicted value · {fmtMoney(totals.topValue)}</div>
        </div>
        <div className="tile">
          <div className="label">Due a second order</div>
          <div className="value">{fmtInt(secondOrder.total)}</div>
          <div className="delta">
            First message at day {schedule.first}, the median gap{schedule.twoMessages ? `, second at day ${schedule.second}` : ""} · lapsed after day{" "}
            {schedule.stop}
          </div>
        </div>
        <div className="tile">
          <div className="label">Protected from discounts</div>
          <div className="value">{fmtInt(protect.total)}</div>
          <div className="delta">
            {totals.value ? fmtPct(protect.value / totals.value) : "—"} of predicted value · {PROTECT.minOrders}+ orders, {fmtPct(PROTECT.fullPriceShare)}+ of
            units at full price
          </div>
        </div>
        <div className="tile">
          <div className="label">
            <span className={`dot ${posCoverage === null ? "" : posCoverage >= 0.7 ? "good" : "warn"}`} />
            Store orders with a customer
          </div>
          <div className="value">{posCoverage === null ? "—" : fmtPct(posCoverage)}</div>
          <div className="delta">
            Last 90 days · online {notes.coverage.online === null ? "—" : fmtPct(notes.coverage.online)}. A store sale with no customer makes them look lapsed
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Where customers stand</h2>
          <span className="label">
            One order: nudged after {notes.secondOrder.nudgeDays} days, lapsed after {notes.secondOrder.lapseDays}, from this brand&apos;s own second orders
          </span>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>Customers</th>
                <th className="right">How many</th>
                <th className="right">Share</th>
                <th className="right">Orders each</th>
                <th className="right">Spent each</th>
                <th className="right" title="Predicted net sales over the next 52 weeks, per customer">
                  Next 52 weeks, each
                </th>
                <th className="right">Next 52 weeks, all</th>
              </tr>
            </thead>
            <tbody>
              {segments.map((s) => (
                <tr key={s.segment}>
                  <td>
                    <span className={`dot ${SEGMENT_TEXT[s.segment].tone}`} />
                    <strong>{SEGMENT_TEXT[s.segment].name}</strong>
                    <div className="reason">{SEGMENT_TEXT[s.segment].who}</div>
                  </td>
                  <td className="right">{fmtInt(s.customers)}</td>
                  <td className="right">{totals.customers ? fmtPct(s.customers / totals.customers) : "—"}</td>
                  <td className="right">{s.customers ? fmt1(s.orders) : "—"}</td>
                  <td className="right">{s.customers ? fmtMoney(s.spend) : "—"}</td>
                  <td className="right">{s.customers ? fmtMoney(s.value / s.customers) : "—"}</td>
                  <td className="right">{fmtMoney(s.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Lists to send</h2>
          <span className="label">Each with a random group held back</span>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>List</th>
                <th>What to send</th>
                <th className="right">Acting on</th>
                <th className="right">Held back</th>
                <th className="right">Their predicted value</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lists.map((l) => (
                <tr key={l.id}>
                  <td>
                    <strong>{l.name}</strong>
                    <div className="reason">{l.who}</div>
                  </td>
                  <td className="reason">{l.send}</td>
                  <td className="right nowrap">
                    {fmtInt(l.sending)} <span className="muted">· {LISTS[l.id].kind === "protect" ? "protect" : "send"}</span>
                  </td>
                  <td className="right nowrap">
                    {fmtInt(l.held)} <span className="muted">· {LISTS[l.id].holdoutPct}%</span>
                  </td>
                  <td className="right">{fmtMoney(l.value)}</td>
                  <td className="right">
                    <a className="btn small ghost" href={`/marketing/lists/${l.id}`} download>
                      Download
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section" id="results">
        <div className="section-head">
          <h2 className="title">Results</h2>
          <span className="label">Last 6 months · back within 60 days of the send</span>
        </div>
        {results.lists.length === 0 ? (
          <div className="panel empty">Starts with the first list downloaded.</div>
        ) : (
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>List</th>
                  <th className="right">Messaged</th>
                  <th className="right">Came back</th>
                  <th className="right">Held back</th>
                  <th className="right">Came back</th>
                  <th className="right">Customers kept</th>
                  <th className="right">Extra sales</th>
                  <th className="right">Chance it is luck</th>
                </tr>
              </thead>
              <tbody>
                {results.lists.map((r) => (
                  <tr key={r.list}>
                    <td>
                      <strong>{r.name}</strong>
                    </td>
                    <td className="right">{fmtInt(r.messaged)}</td>
                    <td className="right">{r.messaged ? fmtPct(r.backMessaged / r.messaged) : "—"}</td>
                    <td className="right">{fmtInt(r.held)}</td>
                    <td className="right">{r.held ? fmtPct(r.backHeld / r.held) : "—"}</td>
                    <td className="right">{fmtInt(Math.max(0, r.kept))}</td>
                    <td className="right">{fmtMoney(r.extraSales)}</td>
                    <td className="right">{r.pValue === null ? "—" : r.pValue < 0.001 ? "<0.1%" : fmtPct(r.pValue)}</td>
                  </tr>
                ))}
                <tr className="group-row">
                  <td>All lists</td>
                  <td className="right">{fmtInt(results.messaged)}</td>
                  <td />
                  <td />
                  <td />
                  <td className="right">{fmtInt(Math.max(0, results.kept))}</td>
                  <td className="right">{fmtMoney(results.extraSales)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      {picks.length ? (
        <section className="section">
          <div className="section-head">
            <h2 className="title">Second order: what the message suggests</h2>
            <span className="label">Second order, by first style</span>
          </div>
          <div className="panel table-wrap">
            <table className="middle">
              <thead>
                <tr>
                  <th>First style</th>
                  <th className="right">Customers who started with it</th>
                  <th>Most often bought next</th>
                </tr>
              </thead>
              <tbody>
                {picks.map((p) => (
                  <tr key={p.family}>
                    <td className="style-cell">
                      <div className="with-thumb">
                        <Thumb title={p.title} color={p.color} category={p.category} imageUrl={p.imageUrl} />
                        <div>{p.title}</div>
                      </div>
                    </td>
                    <td className="right">{fmtInt(p.starters)}</td>
                    <td className="reason picks">
                      {p.next.map((n) => (
                        <span key={n.title} className="pick">
                          {n.title} <span className="muted">{fmtPct(n.share)}</span>
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2 className="title">First Buys That Bring Customers Back</h2>
          <span className="label">
            {judged.length} style families with {FRONT_DOOR.minBuyers}+ first-time buyers · colours counted together
          </span>
        </div>
        <div className="panel table-wrap">
          <FrontDoorTable rows={top} windowDays={notes.windowDays} shrinkBuyers={notes.shrinkBuyers}>
            {judged.length > top.length + bottom.length ? (
              <tr className="gap-row">
                <td colSpan={8}>{judged.length - top.length - bottom.length} more close to the usual rate · all of them are listed under the table</td>
              </tr>
            ) : null}
            {bottom.map((d) => (
              <FrontDoorRow key={d.family} d={d} windowDays={notes.windowDays} />
            ))}
          </FrontDoorTable>
        </div>
        {hidden > 0 ? (
          <details className="more">
            <summary>All {doors.length} style families, strongest first</summary>
            <div className="panel table-wrap">
              <FrontDoorTable rows={[...judged, ...doors.filter((d) => d.call === "too_few")]} windowDays={notes.windowDays} shrinkBuyers={notes.shrinkBuyers} />
            </div>
          </details>
        ) : null}
      </section>

      <div className="two-col">
        <section className="section">
          <div className="section-head">
            <h2 className="title">Regions</h2>
            <span className="label">Last 90 days, orders with a customer</span>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Region</th>
                  <th className="right">Orders</th>
                  <th className="right">From returning customers</th>
                  <th>Leads with</th>
                </tr>
              </thead>
              <tbody>
                {notes.regions.slice(0, 12).map((r) => (
                  <tr key={r.code}>
                    <td>{regionName(r.code)}</td>
                    <td className="right">{fmtInt(r.orders)}</td>
                    <td className="right">{fmtPct(r.returningShare)}</td>
                    <td className="reason">
                      {Math.round(r.returningShare * 100) < 40 ? "New region: first buys that bring people back, and proven sellers" : Math.round(r.returningShare * 100) > 60 ? "Home region: new arrivals" : "A mix of both"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="section">
          <div className="section-head">
            <h2 className="title">The models</h2>
          </div>
          <div className="panel" style={{ padding: "18px 22px" }}>
            <dl className="facts">
              <dt>Buys every, while active</dt>
              <dd>{Math.round(weeksBetween)} weeks</dd>
              <dt>Stop after any order</dt>
              <dd>{fmtPct(stopShare)}</dd>
              <dt>Repeat order</dt>
              <dd>{meanOrder === null ? "Own average" : fmtMoney(meanOrder)}</dd>
              {notes.spendFrequencyCorrelation === null ? null : (
                <>
                  <dt>Spend and frequency correlation</dt>
                  <dd>{notes.spendFrequencyCorrelation.toFixed(2)}</dd>
                </>
              )}
            </dl>
          </div>
        </section>
      </div>
    </>
  );
}

function FrontDoorTable({ rows, windowDays, shrinkBuyers, children }: { rows: FrontDoorRowData[]; windowDays: number; shrinkBuyers: number; children?: React.ReactNode }) {
  return (
    <table className="middle">
      <thead>
        <tr>
          <th>Style</th>
          <th className="right">First-time buyers</th>
          <th className="right" title={`Second order within ${windowDays} days, against buyers who started in the same channel, at the same discount, in the same month`}>
            Back within {windowDays} days
          </th>
          <th className="right" title={`Shrunk toward ×1.00 by ${shrinkBuyers} average buyers, so a small sample can't crown a style`}>
            Score
          </th>
          <th className="right">At 30% off+</th>
          <th className="right">In stores</th>
          <th className="right">Sizes online</th>
          <th>Call</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => (
          <FrontDoorRow key={d.family} d={d} windowDays={windowDays} />
        ))}
        {children}
      </tbody>
    </table>
  );
}

function FrontDoorRow({ d, windowDays }: { d: FrontDoorRowData; windowDays: number }) {
  const tag = CALL_TAG[d.call];
  const brokenSizes = d.sizesTotal > 0 && d.sizesOnline / d.sizesTotal < 0.8;
  return (
    <tr>
      <td className="style-cell">
        <div className="with-thumb">
          <Thumb title={d.title} color={d.color} category={d.category} imageUrl={d.imageUrl} />
          <div>{d.title}</div>
        </div>
      </td>
      <td className="right">{fmtInt(d.firstBuyers)}</td>
      <td className="right nowrap">
        {d.firstBuyers ? (
          <>
            {fmtPct(d.returned / d.firstBuyers)} <span className="muted">· {fmtPct(d.expected / d.firstBuyers)} expected</span>
          </>
        ) : (
          <span className="muted">No first orders {windowDays} days old</span>
        )}
      </td>
      <td className="right">{d.firstBuyers ? times(d.lift) : <span className="muted">—</span>}</td>
      <td className="right">{d.firstBuyers ? fmtPct(d.discountedShare) : "—"}</td>
      <td className="right">{d.firstBuyers ? fmtPct(d.storeShare) : "—"}</td>
      <td className={`right${brokenSizes ? " bad-text" : ""}`}>
        {d.sizesOnline}/{d.sizesTotal}
      </td>
      <td>
        {tag ? <span className={`tag ${tag.tone}`}>{tag.label}</span> : null}
        {d.call === "front_door" && brokenSizes ? <span className="tag bad">Fix sizes before pushing</span> : null}
        {d.call === "weak_front_door" ? <div className="reason">Keep out of prospecting ads</div> : null}
      </td>
    </tr>
  );
}
