import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { fmtInt, fmtMoney, fmtPct } from "@/lib/format";
import { daysBetween, isLate, STATUS_TEXT } from "@/lib/suppliers/logic";
import { purchaseOrders, supplierList } from "@/lib/suppliers/queries";
import { createSupplier } from "./actions";
import { countryName, dueText, onTimeDot } from "./shared";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Suppliers" };

export default async function SuppliersPage() {
  const session = await requireSession();
  const [suppliers, open] = await Promise.all([supplierList(session.brandId), purchaseOrders(session.brandId, { open: true })]);
  const today = new Date();
  const totals = suppliers.reduce(
    (a, s) => ({ value: a.value + s.openValue, units: a.units + s.openUnits, pos: a.pos + s.openPos, received: a.received + s.receivedPos, onTime: a.onTime + s.onTimePos }),
    { value: 0, units: 0, pos: 0, received: 0, onTime: 0 },
  );
  const late = open.filter((po) => isLate(po, today));
  const next30 = open.filter((po) => po.expectedAt && daysBetween(today, po.expectedAt) >= 0 && daysBetween(today, po.expectedAt) <= 30);

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Who makes it</h1>
          <p className="subtitle">
            Every supplier with their terms, their delivery record and how their styles are selling, kept current by each order you
            place, ship and receive.
          </p>
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="label">On order</div>
          <div className="value">{fmtMoney(totals.value)}</div>
          <div className="delta">
            {fmtInt(totals.units)} units on {fmtInt(totals.pos)} open orders, at cost
          </div>
        </div>
        <div className="tile">
          <div className="label">Arriving in 30 days</div>
          <div className="value">{fmtInt(next30.reduce((a, p) => a + p.units, 0))}</div>
          <div className="delta">units on {next30.length} orders</div>
        </div>
        <div className="tile">
          <div className="label">
            <span className={`dot ${late.length ? "bad" : "good"}`} />
            Late now
          </div>
          <div className="value">{late.length}</div>
          <div className="delta">{late.length ? late.map((p) => `${p.number} (${p.supplier})`).join(", ") : "Every open order is on schedule"}</div>
        </div>
        <div className="tile">
          <div className="label">On time, 12 months</div>
          <div className="value">{totals.received ? fmtPct(totals.onTime / totals.received) : "—"}</div>
          <div className="delta">
            {totals.onTime} of {totals.received} orders landed within 3 days of their date
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Suppliers</h2>
          <span className="label">Selling figures are the last four weeks, all channels</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Supplier</th>
                <th className="right">Lead time</th>
                <th className="right">On time</th>
                <th className="right">Open orders</th>
                <th className="right">On order</th>
                <th className="right">Styles</th>
                <th className="right">Sold, 4 wks</th>
                <th className="right">Sell-through</th>
                <th className="right">Margin</th>
              </tr>
            </thead>
            <tbody>
              {suppliers.length === 0 && (
                <tr>
                  <td colSpan={9} className="empty">
                    No suppliers yet. Add your first below.
                  </td>
                </tr>
              )}
              {suppliers.map((s) => {
                const rate = s.receivedPos ? s.onTimePos / s.receivedPos : null;
                return (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/suppliers/${s.id}`}>{s.name}</Link>
                      <div className="muted small-text">
                        {[s.city, countryName(s.country)].filter(Boolean).join(", ")} · {s.kind}
                        {s.status !== "active" && <span className="tag warn">{s.status}</span>}
                      </div>
                    </td>
                    <td className="right nowrap">
                      {s.leadTimeDays} d
                      {s.actualLeadDays !== null && (
                        <div className={`small-text ${s.actualLeadDays > s.leadTimeDays + 7 ? "late" : "muted"}`}>actual {s.actualLeadDays} d</div>
                      )}
                    </td>
                    <td className="right nowrap">
                      {rate === null ? (
                        <span className="muted">No deliveries</span>
                      ) : (
                        <>
                          <span className={`dot ${onTimeDot(rate)}`} />
                          {fmtPct(rate)}
                        </>
                      )}
                    </td>
                    <td className="right">
                      {s.openPos}
                      {s.latePos > 0 && <div className="small-text late">{s.latePos} late</div>}
                    </td>
                    <td className="right">
                      {fmtMoney(s.openValue)}
                      <div className="muted small-text">{fmtInt(s.openUnits)} units</div>
                    </td>
                    <td className="right">{s.styles}</td>
                    <td className="right">
                      {fmtMoney(s.sales4w)}
                      <div className="muted small-text">{fmtInt(s.units4w)} units</div>
                    </td>
                    <td className="right">{s.sellThrough4w === null ? "—" : fmtPct(s.sellThrough4w)}</td>
                    <td className="right">{s.margin4w === null ? "—" : fmtPct(s.margin4w)}</td>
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
            <h2 className="title">Coming in</h2>
            <span className="label">Open orders by the date they are due in the warehouse</span>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Status</th>
                  <th className="right">Units</th>
                  <th className="right">Cost</th>
                  <th className="right">Due</th>
                </tr>
              </thead>
              <tbody>
                {open.length === 0 && (
                  <tr>
                    <td colSpan={5} className="empty">
                      No open orders.
                    </td>
                  </tr>
                )}
                {open.map((po) => {
                  const due = dueText(po, today);
                  return (
                    <tr key={po.id}>
                      <td>
                        <Link href={`/suppliers/${po.supplierId}`}>{po.number}</Link>
                        <div className="muted small-text">
                          {po.supplier} · {po.styles}
                        </div>
                      </td>
                      <td className="nowrap">{STATUS_TEXT[po.status]}</td>
                      <td className="right">{fmtInt(po.units)}</td>
                      <td className="right">{fmtMoney(po.value)}</td>
                      <td className={`right nowrap ${due.cls}`}>{due.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <details className="panel form-panel">
            <summary>
              <span className="title">Add a supplier</span>
              <span className="label">Factory, agent, mill or trims</span>
            </summary>
            <form action={createSupplier} className="form-panel" style={{ padding: 0 }}>
              <label className="field">
                <span className="label">Name</span>
                <input type="text" name="name" required maxLength={120} />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span className="label">City</span>
                  <input type="text" name="city" maxLength={80} />
                </label>
                <label className="field">
                  <span className="label">Country code</span>
                  <input type="text" name="country" maxLength={2} placeholder="PT" />
                </label>
                <label className="field">
                  <span className="label">Kind</span>
                  <select name="kind" defaultValue="factory">
                    <option value="factory">Factory</option>
                    <option value="agent">Agent</option>
                    <option value="mill">Mill</option>
                    <option value="trims">Trims</option>
                    <option value="other">Other</option>
                  </select>
                </label>
                <label className="field">
                  <span className="label">Lead time, days</span>
                  <input type="number" name="lead_time_days" defaultValue={90} min={1} max={400} />
                </label>
                <label className="field">
                  <span className="label">Deposit %</span>
                  <input type="number" name="deposit_pct" defaultValue={30} min={0} max={100} />
                </label>
                <label className="field">
                  <span className="label">Balance, days after shipping</span>
                  <input type="number" name="balance_days" defaultValue={30} min={0} max={180} />
                </label>
              </div>
              <button className="btn small" type="submit">
                Add supplier
              </button>
            </form>
          </details>
        </section>
      </div>
      <TabAssumptions tab="suppliers" />
    </>
  );
}
