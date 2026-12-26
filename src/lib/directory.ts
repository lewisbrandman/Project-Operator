import { query, queryOne, type Queryable } from "./db";
import { cleanTags, isForTag, isMakesTag, suits } from "./tags";

export const SUPPLIER_KINDS = { factory: "Factory", mill: "Mill", agent: "Agent", trims: "Trims", brand: "Brand", distributor: "Distributor" } as const;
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
  domain: string | null;
  why: string | null;
  customers: string[];
  scale: string | null;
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
  domain: string | null;
  logo: string | null;
  why: string | null;
};

type SupplierRow = {
  id: string; slug: string; name: string; country: string | null; city: string | null; website: string | null; kind: string;
  for_tags: string[]; makes_tags: string[]; specialties: string | null; certifications: string[]; min_order: string | null;
  contact: string | null; source: string | null; checked_on: Date | null; domain: string | null; why: string | null; customers: string[]; scale: string | null;
};
const iso = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const supplierOf = (r: SupplierRow): DirectorySupplier => ({
  id: r.id, slug: r.slug, name: r.name, country: r.country, city: r.city, website: r.website, kind: r.kind,
  forTags: r.for_tags, makesTags: r.makes_tags, specialties: r.specialties, certifications: r.certifications,
  minOrder: r.min_order, contact: r.contact, source: r.source, checkedOn: iso(r.checked_on),
  domain: r.domain, why: r.why, customers: r.customers ?? [], scale: r.scale,
});

export async function brandTags(brandId: string, db?: Queryable): Promise<string[]> {
  const row = await queryOne<{ tags: string[] }>(`select tags from brands where id = $1`, [brandId], db);
  return row?.tags ?? [];
}

/** What the directory needs to know about a brand: its tags and home country. */
export async function brandProfile(brandId: string, db?: Queryable): Promise<{ tags: string[]; country: string | null }> {
  const row = await queryOne<{ tags: string[]; country: string | null }>(`select tags, country from brands where id = $1`, [brandId], db);
  return { tags: row?.tags ?? [], country: row?.country ?? null };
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
    domain: string | null; logo: string | null; why: string | null;
  }>(`select * from capital_sources where verified order by kind, name`, [], db);
  return rows
    .map((r) => ({
      id: r.id, slug: r.slug, name: r.name, kind: r.kind, website: r.website, regions: r.regions, forTags: r.for_tags,
      makesTags: r.makes_tags, size: r.size, terms: r.terms, contact: r.contact, source: r.source, checkedOn: iso(r.checked_on),
      domain: r.domain, logo: r.logo, why: r.why,
    }))
    .filter((c) => suits(c, tags));
}

/** The order lenders are listed in: banks first, then the rest by how a brand usually reaches for them. */
const KIND_ORDER = ["bank_corporate", "bank_abl", "nonbank_abl", "private_credit", "inventory_finance", "revenue_based", "factoring", "supply_chain_finance", "trade_finance", "government", "venture_debt", "equity"];

/**
 * Who can lend to a brand: checked capital sources that suit its tags and work in its
 * home country (a Canadian brand sees the Canadian banks; a US brand the US ones).
 */
export async function lendersFor(brandId: string, db?: Queryable): Promise<{ list: CapitalSource[]; country: string | null }> {
  const { tags, country } = await brandProfile(brandId, db);
  const list = (await capitalSources(tags, db))
    .filter((c) => !country || !c.regions.length || c.regions.includes(country))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  return { list, country };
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
/** "td.com" from "td.com", "www.td.com" or "https://www.td.com/ca/en". */
export function domainOf(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = v.trim().toLowerCase();
  let host = t;
  try {
    host = new URL(/^https?:\/\//.test(t) ? t : `https://${t}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}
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
    contact: safeContact(raw.contact) ?? safeContact(raw.email) ?? safeContact(raw.contact_page),
    source: safeUrl(raw.source),
    verified: raw.verified === true,
    checkedOn: day(raw.checked_on),
    domain: domainOf(raw.domain) ?? domainOf(raw.website),
    why: text(raw.why),
    customers: list(raw.customers).slice(0, 12).map((c) => c.slice(0, 80)),
    scale: text(raw.scale, 160),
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
    contact: safeContact(raw.contact) ?? safeContact(raw.email) ?? safeContact(raw.contact_page),
    source: safeUrl(raw.source),
    verified: raw.verified === true,
    checkedOn: day(raw.checked_on),
    domain: domainOf(raw.domain) ?? domainOf(raw.website),
    logo: safeUrl(raw.logo)?.startsWith("https:") ? safeUrl(raw.logo) : null,
    why: text(raw.why),
  };
}

/**
 * Upserts the research files' entries by slug. An entry that was in the directory
 * but has left a file stops showing, so a supplier found not to be real goes away.
 * Returns how many of each were loaded.
 */
export async function loadDirectory(db: Queryable, suppliers: unknown[], capital: unknown[]) {
  let s = 0;
  let c = 0;
  const supplierSlugs: string[] = [];
  const capitalSlugs: string[] = [];
  for (const raw of suppliers) {
    const e = raw && typeof raw === "object" ? parseSupplier(raw as Record<string, unknown>) : null;
    if (!e) continue;
    supplierSlugs.push(e.slug);
    await db.query(
      `insert into directory_suppliers (slug, name, country, city, website, kind, for_tags, makes_tags, specialties, certifications, min_order, contact, source, verified, checked_on, domain, why, customers, scale)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       on conflict (slug) do update set name = excluded.name, country = excluded.country, city = excluded.city, website = excluded.website,
         kind = excluded.kind, for_tags = excluded.for_tags, makes_tags = excluded.makes_tags, specialties = excluded.specialties,
         certifications = excluded.certifications, min_order = excluded.min_order, contact = excluded.contact, source = excluded.source,
         verified = excluded.verified, checked_on = excluded.checked_on, domain = excluded.domain, why = excluded.why,
         customers = excluded.customers, scale = excluded.scale, updated_at = now()`,
      [e.slug, e.name, e.country, e.city, e.website, e.kind, e.forTags, e.makesTags, e.specialties, e.certifications, e.minOrder, e.contact, e.source, e.verified, e.checkedOn, e.domain, e.why, e.customers, e.scale],
    );
    s += 1;
  }
  for (const raw of capital) {
    const e = raw && typeof raw === "object" ? parseCapital(raw as Record<string, unknown>) : null;
    if (!e) continue;
    capitalSlugs.push(e.slug);
    await db.query(
      `insert into capital_sources (slug, name, kind, website, regions, for_tags, makes_tags, size, terms, contact, source, verified, checked_on, domain, logo, why)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       on conflict (slug) do update set name = excluded.name, kind = excluded.kind, website = excluded.website, regions = excluded.regions,
         for_tags = excluded.for_tags, makes_tags = excluded.makes_tags, size = excluded.size, terms = excluded.terms,
         contact = excluded.contact, source = excluded.source, verified = excluded.verified,
         checked_on = excluded.checked_on, domain = excluded.domain, logo = excluded.logo, why = excluded.why, updated_at = now()`,
      [e.slug, e.name, e.kind, e.website, e.regions, e.forTags, e.makesTags, e.size, e.terms, e.contact, e.source, e.verified, e.checkedOn, e.domain, e.logo, e.why],
    );
    c += 1;
  }
  if (supplierSlugs.length) await db.query(`update directory_suppliers set verified = false, updated_at = now() where verified and not (slug = any($1))`, [supplierSlugs]);
  if (capitalSlugs.length) await db.query(`update capital_sources set verified = false, updated_at = now() where verified and not (slug = any($1))`, [capitalSlugs]);
  return { suppliers: s, capital: c };
}
