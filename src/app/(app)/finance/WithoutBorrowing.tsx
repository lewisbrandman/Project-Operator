import { NO_BORROWING } from "@/lib/finance/pricing";

const ext = (href: string | null, text: string) =>
  href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {text} ↗
    </a>
  ) : (
    text
  );

/** For brands with enough free cash: what cash earns instead of funding stock, and what cash-rich brands do. */
export function WithoutBorrowing() {
  const { yields, companies, read, noBorrowings, unusedLine } = NO_BORROWING;
  if (!yields.length && !companies.length) return null;
  return (
    <div className="panel table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: "30%" }}>
              Without borrowing
              {read && noBorrowings !== null ? (
                <div className="muted th-note">
                  {noBorrowings} of {read} cash-rich brands report no borrowings{unusedLine ? `; ${unusedLine} keep an unused line` : ""}
                </div>
              ) : null}
            </th>
            <th style={{ width: "22%" }}>Cash</th>
            <th>Debt</th>
            <th>Line kept unused</th>
            <th>What the cash does</th>
          </tr>
        </thead>
        <tbody>
          {companies.map((c) => (
            <tr key={c.company}>
              <td>
                <strong>{ext(c.source, c.company)}</strong>
                {c.detail && <div className="reason">{c.detail}</div>}
              </td>
              <td className="small-text">{c.cash}</td>
              <td className="small-text muted">{c.debt ?? "—"}</td>
              <td className="small-text muted">{c.backstop ?? "—"}</td>
              <td className="small-text">{c.uses.length ? c.uses.map((u) => u[0]!.toUpperCase() + u.slice(1)).join(", ") : "—"}</td>
            </tr>
          ))}
          {yields.length > 0 && (
            <tr className="group-row">
              <td colSpan={5}>What cash earns instead</td>
            </tr>
          )}
          {yields.map((y) => (
            <tr key={y.what}>
              <td colSpan={4}>{ext(y.source, y.what)}</td>
              <td className="nowrap">
                <strong>{y.value}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
