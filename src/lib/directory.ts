import { query, queryOne, type Queryable } from "./db";
import { cleanTags, isForTag, isMakesTag, suits } from "./tags";

export const SUPPLIER_KINDS = { factory: "Factory", mill: "Mill", agent: "Agent", trims: "Trims" } as const;
export const CAPITAL_KINDS = {
  bank_corporate: "Corporate banking",
  bank_abl: "Bank ABL",
  nonbank_abl: "Non-bank ABL",
  private_credit: "Private credit",
  revenue_based: "Revenue-based",
  factoring: "Factoring",
  supply_chain_finance: "Supply chain finance",
  inventory_finance: "Inventory finance",
  equity: "Equity",
  trade_finance: "Trade finance",
  government: "Government",
  venture_debt: "Venture debt",
} as const;

export type DirectorySupplier = {
  id: string;
  slug: string;
  name: string;
  country: string | null;
  city: string | null;
  website: string | null;
  kind: string;
  forTags: string[];
  makesTags: string[];
  specialties: string | null;
  certifications: string[];
  minOrder: string | null;
  contact: string | null;
  source: string | null;
  checkedOn: string | null;
};

export type CapitalSource = {
  id: string;
  slug: string;
  name: string;
  kind: string;
  website: string | null;
  regions: string[];
  forTags: string[];
  makesTags: string[];
  size: string | null;
  terms: string | null;
  contact: string | null;
  source: string | null;
  checkedOn: string | null;
};

type SupplierRow = {
  id: string; slug: string; name: string; country: string | null; city: string | null; website: string | null; kind: string;
  for_tags: string[]; makes_tags: string[]; specialties: string | null; certifications: string[]; min_order: string | null;
  contact: string | null; source: string | null; checked_on: Date | null;
};
const iso = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const supplierOf = (r: SupplierRow): DirectorySupplier => ({
  id: r.id, slug: r.slug, name: r.name, country: r.country, city: r.city, website: r.website, kind: r.kind,
  forTags: r.for_tags, makesTags: r.makes_tags, specialties: r.specialties, certifications: r.certifications,
  minOrder: r.min_order, contact: r.contact, source: r.source, checkedOn: iso(r.checked_on),
});

export async function brandTags(brandId: string, db?: Queryable): Promise<string[]> {
  const row = await queryOne<{ tags: string[] }>(`select tags from brands where id = $1`, [brandId], db);
  return row?.tags ?? [];
}

/** The shared suppliers that suit a brand's tags. */
export async function directorySuppliers(tags: string[], db?: Queryable): Promise<DirectorySupplier[]> {
  const rows = await query<SupplierRow>(`select * from directory_suppliers where verified order by country, name`, [], db);
  return rows.map(supplierOf).filter((s) => suits(s, tags));
}

export async function directorySupplier(slug: string, db?: Queryable): Promise<DirectorySupplier | null> {
  const row = await queryOne<SupplierRow>(`select * from directory_suppliers where slug = $1 and verified`, [slug], db);
  return row ? supplierOf(row) : null;
}

/** The capital sources that suit a brand's tags. */
export async function capitalSources(tags: string[], db?: Queryable): Promise<CapitalSource[]> {
  const rows = await query<{
    id: string; slug: string; name: string; kind: string; website: string | null; regions: string[]; for_tags: string[];
    makes_tags: string[]; size: string | null; terms: string | null; contact: string | null; source: string | null; checked_on: Date | null;
  }>(`select * from capital_sources where verified order by kind, name`, [], db);
  return rows
    .map((r) => ({
      id: r.id, slug: r.slug, name: r.name, kind: r.kind, website: r.website, regions: r.regions, forTags: r.for_tags,
      makesTags: r.makes_tags, size: r.size, terms: r.terms, contact: r.contact, source: r.source, checkedOn: iso(r.checked_on),
    }))
    .filter((c) => suits(c, tags));
}

// --- Loading the research files --------------------------------------------

export const slugify = (...parts: (string | null | undefined)[]) =>
  parts
    .filter(Boolean)
    .join(" ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);

/** An http(s) link, or null. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A public contact: an email address or a web link. */
export function safeContact(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/^mailto:/i, "");
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return t.toLowerCase();
  return safeUrl(t);
}

const text = (v: unknown, max = 400) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : []);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v.trim()) ? v.trim().slice(0, 10) : null);
const country = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : null);

export function parseSupplier(raw: Record<string, unknown>) {
  const name = text(raw.name, 160);
  if (!name) return null;
  const kind = typeof raw.kind === "string" && raw.kind in SUPPLIER_KINDS ? raw.kind : "factory";
  return {
    slug: slugify(name, country(raw.country)),
    name,
    country: country(raw.country),
    city: text(raw.city, 80),
    website: safeUrl(raw.website),
    kind,
    forTags: cleanTags(list(raw.for)).filter(isForTag),
    makesTags: cleanTags(list(raw.makes)).filter(isMakesTag),
    specialties: text(raw.specialties),
    certifications: list(raw.certifications).slice(0, 12),
    minOrder: text(raw.min_order, 120),
    contact: safeContact(raw.contact),
    source: safeUrl(raw.source),
    verified: raw.verified === true,
    checkedOn: day(raw.checked_on),
  };
}

export function parseCapital(raw: Record<string, unknown>) {
  const name = text(raw.name, 160);
  const kind = typeof raw.kind === "string" && raw.kind in CAPITAL_KINDS ? raw.kind : null;
  if (!name || !kind) return null;
  return {
    slug: slugify(name, kind),
    name,
    kind,
    website: safeUrl(raw.website),
    regions: list(raw.regions).map((r) => r.toUpperCase()).filter((r) => /^[A-Z]{2}$/.test(r)),
    forTags: cleanTags(list(raw.for)).filter(isForTag),
    makesTags: cleanTags(list(raw.makes)).filter(isMakesTag),
    size: text(raw.size, 160),
    terms: text(raw.terms),
    contact: safeContact(raw.contact),
    source: safeUrl(raw.source),
    verified: raw.verified === true,
    checkedOn: day(raw.checked_on),
  };
}

/** Upserts the research files' entries by slug. Returns how many of each were loaded. */
export async function loadDirectory(db: Queryable, suppliers: unknown[], capital: unknown[]) {
  let s = 0;
  let c = 0;
  for (const raw of suppliers) {
    const e = raw && typeof raw === "object" ? parseSupplier(raw as Record<string, unknown>) : null;
    if (!e) continue;
    await db.query(
      `insert into directory_suppliers (slug, name, country, city, website, kind, for_tags, makes_tags, specialties, certifications, min_order, contact, source, verified, checked_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (slug) do update set name = excluded.name, country = excluded.country, city = excluded.city, website = excluded.website,
         kind = excluded.kind, for_tags = excluded.for_tags, makes_tags = excluded.makes_tags, specialties = excluded.specialties,
         certifications = excluded.certifications, min_order = excluded.min_order, contact = excluded.contact, source = excluded.source,
         verified = excluded.verified, checked_on = excluded.checked_on, updated_at = now()`,
      [e.slug, e.name, e.country, e.city, e.website, e.kind, e.forTags, e.makesTags, e.specialties, e.certifications, e.minOrder, e.contact, e.source, e.verified, e.checkedOn],
    );
    s += 1;
  }
  for (const raw of capital) {
    const e = raw && typeof raw === "object" ? parseCapital(raw as Record<string, unknown>) : null;
    if (!e) continue;
    await db.query(
      `insert into capital_sources (slug, name, kind, website, regions, for_tags, makes_tags, size, terms, contact, source, verified, checked_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       on conflict (slug) do update set name = excluded.name, kind = excluded.kind, website = excluded.website, regions = excluded.regions,
         for_tags = excluded.for_tags, makes_tags = excluded.makes_tags, size = excluded.size, terms = excluded.terms,
         contact = excluded.contact, source = excluded.source, verified = excluded.verified,
         checked_on = excluded.checked_on, updated_at = now()`,
      [e.slug, e.name, e.kind, e.website, e.regions, e.forTags, e.makesTags, e.size, e.terms, e.contact, e.source, e.verified, e.checkedOn],
    );
    c += 1;
  }
  return { suppliers: s, capital: c };
}
