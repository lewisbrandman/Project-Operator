import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { inputsFor, type TabKey } from "@/lib/inputs";

const DOT = { ready: "good", partial: "warn", missing: "bad" } as const;

/** The inputs a tab runs on, and whether this brand has each. */
export async function TabInputs({ tab }: { tab: TabKey }) {
  const session = await requireSession();
  const rows = await inputsFor(session.brandId, tab);
  return (
    <section className="section">
      <div className="section-head">
        <h2 className="title">Runs on</h2>
        <Link href="/settings#data" className="label">
          All inputs
        </Link>
      </div>
      <div className="input-chips">
        {rows.map((r) => (
          <div key={r.id} className="input-chip" title={`${r.holds} · from ${r.from}`}>
            <span className={`dot ${DOT[r.state]}`} />
            <strong>{r.name}</strong>
            <span className="muted">{r.note}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
