import { requireSession } from "@/lib/auth";
import { myBrands } from "@/lib/brands";
import { fmtInt, fmtMoneyShort } from "@/lib/format";
import { valueAdded, type ValueAdded } from "@/lib/hub/value";
import { openBrand } from "./actions";

export const metadata = { title: "All brands" };

type Row = { saved: number; kept: number; keptSales: number; merch: number; moved: number };

function row(v: ValueAdded): Row {
  return {
    saved: v.suppliers.saved,
    kept: Math.max(0, v.customers.kept),
    keptSales: v.customers.extraSales,
    merch: v.merchandising.held.visits ? v.merchandising.extraSales : 0,
    moved: v.planning.sent ? v.planning.sales : 0,
  };
}

export default async function BrandsPage() {
  const session = await requireSession();
  const brands = await myBrands(session.userId);
  const values = await Promise.all(brands.map((b) => valueAdded(b.id).then(row).catch(() => null)));
  const total = values.reduce<Row>(
    (t, v) => (v ? { saved: t.saved + v.saved, kept: t.kept + v.kept, keptSales: t.keptSales + v.keptSales, merch: t.merch + v.merch, moved: t.moved + v.moved } : t),
    { saved: 0, kept: 0, keptSales: 0, merch: 0, moved: 0 },
  );

  return (
    <>
      <div className="section-head" style={{ alignItems: "baseline" }}>
        <h1 className="display">All brands</h1>
        <span className="label">{brands.length === 1 ? "1 brand" : `${fmtInt(brands.length)} brands`}</span>
      </div>
      <div className="tiles value-tiles" style={{ marginTop: 16 }}>
        <div className="tile">
          <div className="label">Supplier savings</div>
          <div className="value">{fmtMoneyShort(total.saved)}</div>
          <div className="delta">Last 12 months</div>
        </div>
        <div className="tile">
          <div className="label">Customers kept</div>
          <div className="value">{fmtInt(total.kept)}</div>
          <div className="delta">{fmtMoneyShort(total.keptSales)} in sales · 6 months</div>
        </div>
        <div className="tile">
          <div className="label">Merchandising</div>
          <div className="value">{fmtMoneyShort(total.merch)}</div>
          <div className="delta">Extra sales · 30 days</div>
        </div>
        <div className="tile">
          <div className="label">Stock moved</div>
          <div className="value">{fmtMoneyShort(total.moved)}</div>
          <div className="delta">Sold within 4 weeks · 12 weeks</div>
        </div>
      </div>

      <section className="section">
        <div className="panel table-wrap">
          <table className="middle brands-table">
            <thead>
              <tr>
                <th>Brand</th>
                <th className="right">Supplier savings</th>
                <th className="right">Customers kept</th>
                <th className="right">Merchandising</th>
                <th className="right">Stock moved</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {brands.map((b, i) => {
                const v = values[i];
                const here = b.id === session.brandId;
                return (
                  <tr key={b.id}>
                    <td>
                      <div className="brand-cell">
                        <span className="brand-logo">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {b.logo ? <img src={b.logo} alt="" /> : <span>{b.name.slice(0, 1)}</span>}
                        </span>
                        <span>{b.name}</span>
                        {b.isDemo && <span className="demo-tag">Demo data</span>}
                      </div>
                    </td>
                    <td className="right num">{v ? fmtMoneyShort(v.saved) : "—"}</td>
                    <td className="right num">{v ? fmtInt(v.kept) : "—"}</td>
                    <td className="right num">{v ? fmtMoneyShort(v.merch) : "—"}</td>
                    <td className="right num">{v ? fmtMoneyShort(v.moved) : "—"}</td>
                    <td className="right">
                      {here ? (
                        <span className="muted small-text">Open now</span>
                      ) : (
                        <form action={openBrand}>
                          <input type="hidden" name="brandId" value={b.id} />
                          <button className="btn small ghost" type="submit">
                            Open
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
