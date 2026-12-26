import Link from "next/link";
import { notFound } from "next/navigation";
import { Thumb } from "@/components/ProductArt";
import { requireSession } from "@/lib/auth";
import { query } from "@/lib/db";
import { fmt1, fmtInt, fmtMoney, fmtPct, fmtCover } from "@/lib/format";
import { ago } from "@/lib/merch/rank";
import { NEXT_STATUS, STATUS_TEXT } from "@/lib/suppliers/logic";
import { purchaseOrders, supplierActivity, supplierList, supplierStyles } from "@/lib/suppliers/queries";
import { advanceOrder, moveOrderDate, newPurchaseOrder, updateSupplier } from "../actions";
import { countryName, hostOf, dueText, onTimeDot } from "../shared";

export const metadata = { title: "Supplier" };

const NEXT_TEXT: Record<string, string> = { placed: "Place", in_production: "In production", shipped: "Shipped", received: "Received" };

function describe(a: { action: string; details: Record<string, unknown> }) {
  const d = a.details;
  const n = String(d.number ?? "");
  switch (a.action) {
    case "po.placed":
      return { text: `${n} placed${d.expectedAt ? `, due ${fmtDay(String(d.expectedAt))}` : ""}`, dot: "" };
    case "po.drafted":
      return { text: `${n} drafted`, dot: "" };
    case "po.in_production":
      return { text: `${n} went into production`, dot: "" };
    case "po.shipped":
      return { text: `${n} shipped`, dot: "good" };
    case "po.received":
      return { text: `${n} received in the warehouse`, dot: "good" };
    case "po.expected.moved":
      return { text: `${n} moved from ${d.from ? fmtDay(String(d.from)) : "no date"} to ${fmtDay(String(d.to))}${d.reason ? `: ${d.reason}` : ""}`, dot: "warn" };
    case "supplier.created":
      return { text: "Supplier added", dot: "" };
    case "supplier.updated":
      return { text: "Details updated", dot: "" };
    default:
      return { text: a.action, dot: "" };
  }
}
const fmtDay = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default async function SupplierPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [supplier] = await supplierList(session.brandId, { id });
  if (!supplier) notFound();
  const [orders, styles, activity, options] = await Promise.all([
    purchaseOrders(session.brandId, { supplierId: id }),
    supplierStyles(session.brandId, id),
    supplierActivity(session.brandId, id, 24),
    query<{ product_id: string; color: string; title: string; mine: boolean }>(
      `select distinct p.id as product_id, coalesce(v.color, '') as color, p.title, p.supplier_id = $2 as mine
         from products p join variants v on v.product_id = p.id
        where p.brand_id = $1 and (p.supplier_id = $2 or p.supplier_id is null)
        order by mine desc, p.title, color`,
      [session.brandId, id],
    ),
  ]);
  const today = new Date();
  const rate = supplier.receivedPos ? supplier.onTimePos / supplier.receivedPos : null;
  const defaultDue = new Date(today.getTime() + supplier.leadTimeDays * 86_400_000).toISOString().slice(0, 10);
  const place = [supplier.city, countryName(supplier.country)].filter(Boolean).join(", ");

  return (
    <>
      <Link href="/suppliers" className="back">
        ← Suppliers
      </Link>
      <div className="section-head" style={{ marginTop: 12 }}>
        <div>
          <h1 className="display">{supplier.name}</h1>
          <p className="subtitle">
            {place} · {supplier.kind}
            {supplier.status !== "active" && <span className="tag warn" style={{ marginLeft: 10 }}>{supplier.status}</span>}
          </p>
          <p className="terms">
            Lead time {supplier.leadTimeDays} days · {supplier.depositPct}% deposit when placed, balance {supplier.balanceDays} days after shipping ·{" "}
            {supplier.currency}
            {supplier.incoterm ? ` ${supplier.incoterm}` : ""}
            {supplier.moqUnits ? ` · minimum ${fmtInt(supplier.moqUnits)} units` : ""}
          </p>
          {supplier.notes && <p className="terms">{supplier.notes}</p>}
          {(supplier.website || supplier.contactEmail) && (
            <p className="supplier-links">
              {supplier.website && (
                <a className="btn small ghost" href={supplier.website} target="_blank" rel="noopener noreferrer">
                  {hostOf(supplier.website)} ↗
                </a>
              )}
              {supplier.contactEmail && (
                <a className="btn small ghost" href={`mailto:${supplier.contactEmail}`}>
                  {supplier.contactEmail}
                </a>
              )}
            </p>
          )}
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="label">On order</div>
          <div className="value">{fmtMoney(supplier.openValue)}</div>
          <div className="delta">
            {fmtInt(supplier.openUnits)} units on {supplier.openPos} orders
            {supplier.latePos ? <span className="late"> · {supplier.latePos} late</span> : null}
          </div>
        </div>
        <div className="tile">
          <div className="label">
            {rate !== null && <span className={`dot ${onTimeDot(rate)}`} />}On time, 12 months
          </div>
          <div className="value">{rate === null ? "—" : fmtPct(rate)}</div>
          <div className="delta">
            {supplier.onTimePos} of {supplier.receivedPos} deliveries within 3 days
          </div>
        </div>
        <div className="tile">
          <div className="label">Lead time, actual</div>
          <div className="value">{supplier.actualLeadDays === null ? "—" : `${supplier.actualLeadDays} d`}</div>
          <div className="delta">Agreed {supplier.leadTimeDays} days, placed to warehouse</div>
        </div>
        <div className="tile">
          <div className="label">Their styles, 4 weeks</div>
          <div className="value">{fmtMoney(supplier.sales4w)}</div>
          <div className="delta">
            {fmtInt(supplier.units4w)} units
            {supplier.margin4w !== null ? ` · ${fmtPct(supplier.margin4w)} margin` : ""}
            {supplier.sellThrough4w !== null ? ` · ${fmtPct(supplier.sellThrough4w)} sell-through` : ""}
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Orders</h2>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Status</th>
                <th className="right">Units</th>
                <th className="right">Cost</th>
                <th className="right">Placed</th>
                <th className="right">Due</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    No orders yet.
                  </td>
                </tr>
              )}
              {orders.map((po) => {
                const due = dueText(po, today);
                const next = NEXT_STATUS[po.status];
                return (
                  <tr key={po.id}>
                    <td>
                      {po.number}
                      <div className="muted small-text">{po.styles}</div>
                    </td>
                    <td className="nowrap">{STATUS_TEXT[po.status]}</td>
                    <td className="right">
                      {fmtInt(po.units)}
                      {po.status === "received" && po.receivedUnits !== po.units && <div className="small-text late">{fmtInt(po.receivedUnits)} in</div>}
                    </td>
                    <td className="right">{fmtMoney(po.value)}</td>
                    <td className="right nowrap muted">{po.placedAt ? fmtDay(po.placedAt.toISOString()) : "—"}</td>
                    <td className={`right nowrap ${due.cls}`}>{due.text}</td>
                    <td>
                      {next && (
                        <div className="mini-form">
                          <form action={advanceOrder}>
                            <input type="hidden" name="poId" value={po.id} />
                            <input type="hidden" name="supplierId" value={id} />
                            <button className="btn ghost small" type="submit">
                              {NEXT_TEXT[next]}
                            </button>
                          </form>
                          {po.status !== "draft" && (
                            <form action={moveOrderDate} className="mini-form">
                              <input type="hidden" name="poId" value={po.id} />
                              <input type="hidden" name="supplierId" value={id} />
                              <input type="date" name="expectedAt" defaultValue={po.expectedAt?.toISOString().slice(0, 10)} aria-label="New due date" />
                              <input className="reason-input" name="reason" placeholder="Why it moved" aria-label="Why it moved" />
                              <button className="btn ghost small" type="submit">
                                Move
                              </button>
                            </form>
                          )}
                        </div>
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
            <h2 className="title">Their styles</h2>
            <span className="label">Last four weeks, all channels</span>
          </div>
          <div className="panel table-wrap">
            <table className="middle">
              <thead>
                <tr>
                  <th>Style</th>
                  <th className="right">Sold</th>
                  <th className="right">Stock</th>
                  <th className="right">On order</th>
                  <th className="right">Cover</th>
                  <th className="right">Margin</th>
                </tr>
              </thead>
              <tbody>
                {styles.length === 0 && (
                  <tr>
                    <td colSpan={6} className="empty">
                      No styles linked yet. Placing an order links the style.
                    </td>
                  </tr>
                )}
                {styles.map((s) => (
                  <tr key={s.productId}>
                    <td>
                      <div className="with-thumb">
                        <Thumb title={s.title} color={s.colours.split(", ")[0] ?? null} category={s.category} imageUrl={s.imageUrl} />
                        <div>
                          {s.title}
                          <div className="muted small-text">{s.colours}</div>
                        </div>
                      </div>
                    </td>
                    <td className="right">{fmtInt(s.units4w)}</td>
                    <td className="right">{fmtInt(s.stockUnits)}</td>
                    <td className="right">{s.onOrder ? fmtInt(s.onOrder) : "—"}</td>
                    <td className="right nowrap">{s.coverWeeks === null ? <span className="muted">No sales</span> : fmtCover(s.coverWeeks)}</td>
                    <td className="right">{s.margin4w === null ? "—" : fmtPct(s.margin4w)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <details className="panel form-panel section">
            <summary>
              <span className="title">New order</span>
              <span className="label">Split across sizes by what sells</span>
            </summary>
            <form action={newPurchaseOrder} className="form-panel" style={{ padding: 0 }}>
              <input type="hidden" name="supplierId" value={id} />
              <label className="field">
                <span className="label">Style and colour</span>
                <select name="option" required>
                  {options.map((o) => (
                    <option key={`${o.product_id}|${o.color}`} value={`${o.product_id}|${o.color}`}>
                      {o.title}
                      {o.color ? ` · ${o.color}` : ""}
                      {o.mine ? "" : " (not yet linked)"}
                    </option>
                  ))}
                </select>
              </label>
              <div className="form-grid">
                <label className="field">
                  <span className="label">Units</span>
                  <input type="number" name="units" min={1} defaultValue={supplier.moqUnits ?? 300} required />
                </label>
                <label className="field">
                  <span className="label">Unit cost (blank = current)</span>
                  <input type="number" name="unitCost" min={0} step="0.01" />
                </label>
                <label className="field">
                  <span className="label">Due in the warehouse</span>
                  <input type="date" name="expectedAt" defaultValue={defaultDue} required />
                </label>
              </div>
              <div className="actions">
                <button className="btn small" type="submit">
                  Place order
                </button>
                <button className="btn ghost small" type="submit" name="draft" value="1">
                  Save as draft
                </button>
              </div>
            </form>
          </details>
        </section>

        <section>
          <div className="section-head">
            <h2 className="title">Activity</h2>
            <span className="label">Newest first</span>
          </div>
          <div className="panel activity">
            {activity.length === 0 && <div className="empty">Nothing yet.</div>}
            {activity.map((a, i) => {
              const d = describe(a);
              return (
                <div className="activity-row" key={i}>
                  <span className={`dot ${d.dot}`} />
                  <div>
                    <div>{d.text}</div>
                    <div className="label">
                      {a.who ?? (a.actor === "system" ? "Operator" : "Someone")} · {ago(new Date(a.at), today)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <details className="panel form-panel section">
            <summary>
              <span className="title">Details</span>
              <span className="label">Terms and contact</span>
            </summary>
            <form action={updateSupplier} className="form-panel" style={{ padding: 0 }}>
              <input type="hidden" name="supplierId" value={id} />
              <div className="form-grid">
                <label className="field">
                  <span className="label">Status</span>
                  <select name="status" defaultValue={supplier.status}>
                    <option value="active">Active</option>
                    <option value="onboarding">Onboarding</option>
                    <option value="paused">Paused</option>
                  </select>
                </label>
                <label className="field">
                  <span className="label">Lead time, days</span>
                  <input type="number" name="lead_time_days" defaultValue={supplier.leadTimeDays} min={1} max={400} />
                </label>
                <label className="field">
                  <span className="label">Deposit %</span>
                  <input type="number" name="deposit_pct" defaultValue={supplier.depositPct} min={0} max={100} />
                </label>
                <label className="field">
                  <span className="label">Balance, days after shipping</span>
                  <input type="number" name="balance_days" defaultValue={supplier.balanceDays} min={0} max={180} />
                </label>
                <label className="field">
                  <span className="label">Currency</span>
                  <input type="text" name="currency" defaultValue={supplier.currency} maxLength={3} />
                </label>
                <label className="field">
                  <span className="label">Minimum order, units</span>
                  <input type="number" name="moq_units" defaultValue={supplier.moqUnits ?? undefined} min={0} />
                </label>
                <label className="field">
                  <span className="label">Contact</span>
                  <input type="text" name="contact_name" defaultValue={supplier.contactName ?? ""} maxLength={120} />
                </label>
                <label className="field">
                  <span className="label">Contact email</span>
                  <input type="email" name="contact_email" defaultValue={supplier.contactEmail ?? ""} maxLength={200} />
                </label>
                <label className="field">
                  <span className="label">Website</span>
                  <input type="text" name="website" defaultValue={supplier.website ?? ""} placeholder="www.supplier.com" maxLength={200} />
                </label>
              </div>
              <label className="field">
                <span className="label">Notes</span>
                <input type="text" name="notes" defaultValue={supplier.notes ?? ""} maxLength={500} />
              </label>
              <button className="btn small" type="submit">
                Save details
              </button>
            </form>
          </details>
        </section>
      </div>
    </>
  );
}
