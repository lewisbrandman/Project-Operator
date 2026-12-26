import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { brandProfile, directorySuppliers, SUPPLIER_KINDS } from "@/lib/directory";
import { tagLabel, tagLine } from "@/lib/tags";
import { countryName } from "@/lib/countries";
import { ParamSelect } from "@/components/ParamSelect";
import { SuppliersViews } from "../SuppliersViews";
import { hostOf } from "../shared";

export const metadata = { title: "Supplier directory" };

export default async function DirectoryPage({ searchParams }: { searchParams: Promise<{ country?: string; kind?: string }> }) {
  const session = await requireSession();
  const sp = await searchParams;
  const { tags } = await brandProfile(session.brandId);
  const all = await directorySuppliers(tags);
  const countries = [...new Set(all.map((s) => s.country).filter((c): c is string => !!c))]
    .map((c) => ({ value: c, label: countryName(c) ?? c, n: all.filter((s) => s.country === c).length }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  const kinds = Object.entries(SUPPLIER_KINDS).filter(([k]) => all.some((s) => s.kind === k));
  const country = countries.some((c) => c.value === sp.country) ? sp.country! : null;
  const kind = kinds.some(([k]) => k === sp.kind) ? sp.kind! : null;
  const shown = all.filter((s) => (!country || s.country === country) && (!kind || s.kind === kind));
  const keep = (k: "country" | "kind"): Record<string, string> => {
    const o: Record<string, string> = {};
    if (k !== "country" && country) o.country = country;
    if (k !== "kind" && kind) o.kind = kind;
    return o;
  };

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="display">Suppliers</h1>
        </div>
        <SuppliersViews on="directory" />
      </div>

      <section className="section">
        <div className="section-head">
          <div className="head-title">
            <h2 className="title">Directory</h2>
            <span className="label">
              {shown.length} {shown.length === 1 ? "supplier" : "suppliers"}
              {tags.length ? ` · ${tagLine(tags)}` : ""}
            </span>
          </div>
          <div className="head-controls">
            <ParamSelect name="country" label="Country" value={country} all="Every country" keep={keep("country")} options={countries.map((c) => ({ value: c.value, label: `${c.label} (${c.n})` }))} />
            <ParamSelect name="kind" label="Kind" value={kind} all="Every kind" keep={keep("kind")} options={kinds.map(([k, v]) => ({ value: k, label: v }))} />
          </div>
        </div>
        {!tags.length && (
          <div className="notice" style={{ marginBottom: 16 }}>
            <Link href="/settings#profile">Tag your brand</Link> to see only the suppliers that suit it.
          </div>
        )}
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Where</th>
                <th>Kind</th>
                <th>Makes</th>
                <th>Website</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.slug}>
                  <td>
                    <Link href={`/suppliers/directory/${s.slug}`} className="strong-link">
                      {s.name}
                    </Link>
                    {(s.why || s.specialties) && <div className="muted small-text clamp-2">{s.why ?? s.specialties}</div>}
                  </td>
                  <td className="nowrap">{[s.city, countryName(s.country)].filter(Boolean).join(", ")}</td>
                  <td className="muted">{SUPPLIER_KINDS[s.kind as keyof typeof SUPPLIER_KINDS] ?? s.kind}</td>
                  <td className="muted">{s.makesTags.length ? s.makesTags.map(tagLabel).join(", ") : "Apparel"}</td>
                  <td className="nowrap">
                    {s.website ? (
                      <a href={s.website} target="_blank" rel="noopener noreferrer">
                        {hostOf(s.website)} ↗
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    {all.length ? "None here. Try every country." : "Suppliers show here once each one's website has been checked."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
