import { PRICING } from "@/lib/finance/pricing";

const day = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null);

/** Real loan pricing that apparel and retail companies disclosed, each with its source. */
export function WhatOthersPay() {
  if (!PRICING.rows.length) return null;
  const base = [PRICING.sofr && `SOFR ${PRICING.sofr}`, PRICING.corra && `CORRA ${PRICING.corra}`].filter(Boolean).join(", ");
  return (
    <div className="panel table-wrap">
      <table>
        <thead>
          <tr>
            <th>What others pay</th>
            <th>Margin</th>
            <th>
              All in today{base ? <span className="muted"> · {base}{PRICING.asOf ? ` on ${day(PRICING.asOf)}` : ""}</span> : null}
            </th>
            <th>Who</th>
          </tr>
        </thead>
        <tbody>
          {PRICING.rows.map((r) => (
            <tr key={r.type}>
              <td>
                <strong>{r.type}</strong>
              </td>
              <td className="small-text">{r.margin}</td>
              <td className="small-text muted">{r.allIn ?? "—"}</td>
              <td className="small-text">
                {r.examples.map((e) => (
                  <div key={e.who + e.what}>
                    {e.source ? (
                      <a href={e.source} target="_blank" rel="noopener noreferrer" title={e.what}>
                        {e.who} ↗
                      </a>
                    ) : (
                      e.who
                    )}
                    <span className="muted"> · {e.what}</span>
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
