import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { query } from "@/lib/db";
import { fmtDate, fmtInt } from "@/lib/format";
import { startFirstAllocation, startReplenishment } from "./actions";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Allocation" };

const STATUS: Record<string, { text: string; dot: string }> = {
  in_review: { text: "In review", dot: "warn" },
  approved: { text: "Sending to Shopify", dot: "warn" },
  sent: { text: "Sent", dot: "good" },
  partially_sent: { text: "Partly sent", dot: "bad" },
  failed: { text: "Failed", dot: "bad" },
  discarded: { text: "Discarded", dot: "" },
};

export default async function AllocationPage() {
  const session = await requireSession();
  const runs = await query<{
    id: string;
    kind: string;
    status: string;
    created_at: Date;
    summary: { lines?: number; units?: number; stores?: number; unitsShort?: number };
    created_by_name: string | null;
  }>(
    `select r.id, r.kind, r.status, r.created_at, r.summary, u.name as created_by_name
       from allocation_runs r left join users u on u.id = r.created_by
      where r.brand_id = $1 order by r.created_at desc limit 50`,
    [session.brandId],
  );

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Allocation</h1>
          <p className="subtitle">
            Weekly replenishment from the warehouse to every store, and first allocation of new drops. Every line carries
            its reason; nothing reaches Shopify until you approve it.
          </p>
        </div>
        <div className="actions">
          <form action={startFirstAllocation}>
            <button className="btn ghost" type="submit">
              Allocate new drops
            </button>
          </form>
          <form action={startReplenishment}>
            <button className="btn" type="submit">
              Run replenishment
            </button>
          </form>
        </div>
      </div>

      <div className="panel table-wrap">
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>Created</th>
              <th>Status</th>
              <th className="right">Stores</th>
              <th className="right">Lines</th>
              <th className="right">Units</th>
              <th className="right">Units short</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const status = STATUS[r.status] ?? { text: r.status, dot: "" };
              return (
                <tr key={r.id}>
                  <td>
                    <Link href={`/allocation/${r.id}`}>{r.kind === "replenishment" ? "Replenishment" : "New drops"}</Link>
                  </td>
                  <td className="muted">
                    {fmtDate(r.created_at)}
                    {r.created_by_name ? ` · ${r.created_by_name}` : ""}
                  </td>
                  <td>
                    <span className={`dot ${status.dot}`} />
                    {status.text}
                  </td>
                  <td className="right">{fmtInt(r.summary.stores ?? 0)}</td>
                  <td className="right">{fmtInt(r.summary.lines ?? 0)}</td>
                  <td className="right">{fmtInt(r.summary.units ?? 0)}</td>
                  <td className="right">{fmtInt(r.summary.unitsShort ?? 0)}</td>
                </tr>
              );
            })}
            {runs.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  No runs yet. Run replenishment to see this week&apos;s recommended transfers.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <TabAssumptions tab="allocation" />
    </>
  );
}
