import { Thumb } from "@/components/ProductArt";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtInt, fmtMoney, fmtPct } from "@/lib/format";
import { FRONT_DOOR, LISTS, PROTECT, SEGMENT_TEXT, secondOrderSchedule } from "@/lib/marketing/customers";
import { customerTotals, type FrontDoorRow as FrontDoorRowData, frontDoors, listSummaries, loadModel, secondOrderPicksSummary, segmentSummary } from "@/lib/marketing/queries";
import { regionName } from "@/lib/merch/regions";
import { MarketingViews } from "../MarketingViews";

export const metadata = { title: "Outreach" };

const fmtDay = (d: Date) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const times = (v: number) => `×${v.toFixed(2)}`;

const CALL_TAG = {
  front_door: { label: "Front door", tone: "good" },
  weak_front_door: { label: "Weak front door", tone: "warn" },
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
            <p className="subtitle">Who hears from the brand, when, and what it says, for customers with an order on file.</p>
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

  const [totals, segments, picks, doors, lists] = await Promise.all([
    customerTotals(session.brandId),
    segmentSummary(session.brandId),
    secondOrderPicksSummary(session.brandId),
    frontDoors(session.brandId),
    listSummaries(session.brandId),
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
          <p className="subtitle">
            Customers the brand knows, from an order in store or online: where each stands, what they are worth over the next year, and the
            lists that decide who hears from the brand and what it says. Scored nightly from Shopify orders by customer id alone: no names,
            emails or addresses. Spend is net of discounts and refunds; wholesale is left out.
          </p>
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
          <span className="label">Each list keeps a random group back, so the difference in their orders shows what the list really did</span>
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
        <p className="small-text muted" style={{ marginTop: 10 }}>
          Downloads hold Shopify customer ids and whether each is to act on or held back, for an email tool that matches on the Shopify id. The
          Second order download also says which message is due, their first style and size, three styles to suggest, and whether a discount is
          allowed. Protected customers are left out of every discount, including cart reminders for carted-but-not-bought styles on the
          Merchandising tab. A held-back customer gets the brand&apos;s usual treatment, so the difference shows what the rule did.
        </p>
      </section>

      {picks.length ? (
        <section className="section">
          <div className="section-head">
            <h2 className="title">Second order: what the message suggests</h2>
            <span className="label">What customers who started with each style bought in their second order</span>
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
          <p className="small-text muted" style={{ marginTop: 10, maxWidth: "90ch" }}>
            Shares are of the customers who placed a second order. Each customer&apos;s picks are the first of these in stock online in the size
            they bought, never the style they started with; a style with too few second orders borrows the brand&apos;s overall picks. Read it as
            what tends to come next, not proof that suggesting it causes the order: the holdout tells that.
          </p>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2 className="title">Front doors: first purchases that bring customers back</h2>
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
        <p className="small-text muted" style={{ marginTop: 10, maxWidth: "90ch" }}>
          A front door is a style whose first-time buyers come back more than buyers like them: {times(FRONT_DOOR.lift)} or better, from at
          least {FRONT_DOOR.minBuyers} buyers. It may only mark a good customer rather than make one, so test it against a holdout before it
          pushes on the site. A weak front door sells mostly at 30% off or more, mostly to first-time buyers, who return
          {" "}{times(FRONT_DOOR.weakLift)} as often as the brand&apos;s customers or less.
        </p>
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
                      {Math.round(r.returningShare * 100) < 40 ? "New region: front doors and proven sellers" : Math.round(r.returningShare * 100) > 60 ? "Home region: new arrivals" : "A mix of both"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="section">
          <div className="section-head">
            <h2 className="title">How the scores work</h2>
          </div>
          <div className="panel" style={{ padding: "18px 22px" }}>
            <p className="small-text">
              <strong>Orders.</strong> A modified BG/NBD model reads each customer&apos;s order count, last order and first order. On this
              brand&apos;s orders, a typical customer buys about every {Math.round(weeksBetween)} weeks while active, and {fmtPct(stopShare)} stop
              after any given order, the first included, so a long-silent one-time buyer counts as lapsing.
            </p>
            <p className="small-text">
              <strong>Spend.</strong>{" "}
              {meanOrder === null
                ? "Too few repeat buyers to model order value yet; each customer's own average is used."
                : `A Gamma-Gamma model expects about ${fmtMoney(meanOrder)} a repeat order, pulled toward each customer's own average as they order more.`}{" "}
              {notes.spendFrequencyCorrelation === null
                ? ""
                : `It assumes big spenders don't order more often; here the two correlate at ${notes.spendFrequencyCorrelation.toFixed(2)}, ${Math.abs(notes.spendFrequencyCorrelation) < 0.3 ? "close enough to zero" : "too high to trust the spend forecast fully"}.`}
            </p>
            <p className="small-text">
              <strong>Value.</strong> Expected orders in the next 52 weeks times expected spend per order. The models assume a steady pace of
              buying, which is why Customer base compares cohorts at the same age.
            </p>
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
        {d.call === "weak_front_door" ? <div className="reason">Its markdown brings in buyers who rarely return. Keep it out of prospecting ads.</div> : null}
      </td>
    </tr>
  );
}
