import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { directorySupplier, SUPPLIER_KINDS } from "@/lib/directory";
import { tagLabel } from "@/lib/tags";
import { countryName } from "@/lib/countries";
import { fmtDate } from "@/lib/format";
import { hostOf } from "../../shared";
import { addFromDirectory } from "../actions";

export default async function DirectorySupplierPage({ params }: { params: Promise<{ slug: string }> }) {
  const session = await requireSession();
  const { slug } = await params;
  const s = await directorySupplier(slug);
  if (!s) notFound();
  const mine = await queryOne<{ id: string }>(`select id from suppliers where brand_id = $1 and directory_id = $2 limit 1`, [session.brandId, s.id]);
  const contactIsEmail = !!s.contact && !/^https?:/.test(s.contact);
  const place = [s.city, countryName(s.country)].filter(Boolean).join(", ");

  return (
    <>
      <Link href="/suppliers/directory" className="back">
        ← Directory
      </Link>
      <div className="section-head" style={{ marginTop: 12 }}>
        <div>
          <h1 className="display">{s.name}</h1>
          <p className="subtitle">
            {place}
            {place ? " · " : ""}
            {SUPPLIER_KINDS[s.kind as keyof typeof SUPPLIER_KINDS] ?? s.kind}
          </p>
          <p className="supplier-links">
            {s.website && (
              <a className="btn small" href={s.website} target="_blank" rel="noopener noreferrer">
                {hostOf(s.website)} ↗
              </a>
            )}
            {s.contact && (
              <a className="btn small ghost" href={contactIsEmail ? `mailto:${s.contact}` : s.contact} target={contactIsEmail ? undefined : "_blank"} rel="noopener noreferrer">
                {contactIsEmail ? s.contact : "Contact page ↗"}
              </a>
            )}
          </p>
        </div>
        {mine ? (
          <Link className="btn small ghost" href={`/suppliers/${mine.id}`}>
            In your suppliers
          </Link>
        ) : (
          session.role !== "member" && (
            <form action={addFromDirectory}>
              <input type="hidden" name="slug" value={s.slug} />
              <button className="btn small" type="submit">
                Add to your suppliers
              </button>
            </form>
          )
        )}
      </div>

      <dl className="panel dir-facts">
        {s.why && (
          <>
            <dt>Why look</dt>
            <dd>{s.why}</dd>
          </>
        )}
        {s.specialties && (
          <>
            <dt>Makes</dt>
            <dd>{s.specialties}</dd>
          </>
        )}
        {(s.makesTags.length > 0 || s.forTags.length > 0) && (
          <>
            <dt>For</dt>
            <dd>{[...s.forTags, ...s.makesTags].map(tagLabel).join(" · ")}</dd>
          </>
        )}
        {s.customers.length > 0 && (
          <>
            <dt>Makes for</dt>
            <dd>{s.customers.join(", ")}</dd>
          </>
        )}
        {s.scale && (
          <>
            <dt>Size</dt>
            <dd>{s.scale}</dd>
          </>
        )}
        {s.minOrder && (
          <>
            <dt>Minimum order</dt>
            <dd>{s.minOrder}</dd>
          </>
        )}
        {s.certifications.length > 0 && (
          <>
            <dt>Certified</dt>
            <dd>{s.certifications.join(", ")}</dd>
          </>
        )}
        {s.source && (
          <>
            <dt>Source</dt>
            <dd>
              <a href={s.source} target="_blank" rel="noopener noreferrer">
                {hostOf(s.source)} ↗
              </a>
              {s.checkedOn ? <span className="muted"> · checked {fmtDate(new Date(`${s.checkedOn}T00:00:00Z`))}</span> : null}
            </dd>
          </>
        )}
      </dl>
    </>
  );
}
