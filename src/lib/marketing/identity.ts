import { createHmac } from "node:crypto";
import { query, queryOne, type Queryable } from "../db";

/**
 * One customer per person.
 *
 * A shop keeps one customer record per email, but one person can still hold
 * several: a record in a second store (a US and a Canada shop), a second
 * record made at the till, a guest checkout, a record in another system. The
 * name on them may be spelled differently each time. Operator matches records
 * on their email and phone, never on names, and keeps only keys made from them
 * with the brand's own salt (an HMAC): the key matches the same address again,
 * but nothing turns it back into the address.
 *
 * Records that share a key are one person; so are records linked through a
 * chain of shared keys (an email shared with one, a phone with another). Each
 * person is known by one of their records (orders.person_ref), and every
 * customer figure (the audit, scores, lists, repeat rates) counts people.
 */

export type IdentityKind = "email" | "phone";

/** Lowercase and trimmed. Gmail dots and plus tags are left alone: they can be different inboxes elsewhere. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/**
 * Digits in international form. Ten digits are taken as North American (+1);
 * a number with a leading + keeps its country code. Too short to be a phone: null.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+")) return digits.length >= 8 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits.length >= 8 ? `+${digits}` : null;
}

/** The key for an email or phone: an HMAC with the brand's salt, so it only matches within the brand. */
export function identityKey(salt: string, kind: IdentityKind, raw: string | null | undefined): string | null {
  const value = kind === "email" ? normalizeEmail(raw) : normalizePhone(raw);
  if (!value) return null;
  return createHmac("sha256", salt).update(`${kind}:${value}`).digest("hex").slice(0, 40);
}

export async function identitySalt(brandId: string, db?: Queryable): Promise<string> {
  const row = await queryOne<{ identity_salt: string }>(`select identity_salt from brands where id = $1`, [brandId], db);
  if (!row) throw new Error(`Unknown brand ${brandId}`);
  return row.identity_salt;
}

export type IdentityRecord = { ref: string; source: string; emailKey: string | null; phoneKey: string | null };

/** A guest checkout's record: known only by the key of the email it used. */
export const guestRef = (emailKey: string) => `email:${emailKey}`;

/**
 * Groups records into people: records sharing an email key or a phone key,
 * directly or through others, are one person. Each person is named by one of
 * their records: a shop's own customer record before a guest checkout, then
 * the earliest in sort order, so the same records always give the same name.
 */
export function groupPeople(records: IdentityRecord[]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let node = x;
    while (node !== root) {
      const next = parent.get(node)!;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const rank = (ref: string) => (ref.startsWith("email:") ? 1 : 0);
  const better = (a: string, b: string) => (rank(a) !== rank(b) ? rank(a) < rank(b) : a < b);
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (better(ra, rb)) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  const firstWithKey = new Map<string, string>();
  for (const r of records) parent.set(r.ref, r.ref);
  for (const r of records) {
    for (const key of [r.emailKey && `e:${r.emailKey}`, r.phoneKey && `p:${r.phoneKey}`]) {
      if (!key) continue;
      const seen = firstWithKey.get(key);
      if (seen) union(seen, r.ref);
      else firstWithKey.set(key, r.ref);
    }
  }
  const person = new Map<string, string>();
  for (const r of records) person.set(r.ref, find(r.ref));
  return person;
}

/** Adds or updates records' keys. A key already known is kept when the new sighting has none. */
export async function upsertIdentities(brandId: string, records: IdentityRecord[], db?: Queryable) {
  if (records.length === 0) return;
  const unique = new Map<string, IdentityRecord>();
  for (const r of records) {
    const had = unique.get(r.ref);
    unique.set(r.ref, had ? { ...r, emailKey: r.emailKey ?? had.emailKey, phoneKey: r.phoneKey ?? had.phoneKey } : r);
  }
  const rows = [...unique.values()];
  for (let i = 0; i < rows.length; i += 2000) {
    await query(
      `insert into customer_identities (brand_id, customer_ref, source, email_key, phone_key)
       select $1, r.ref, r.source, r.email_key, r.phone_key
         from jsonb_to_recordset($2::jsonb) as r(ref text, source text, email_key text, phone_key text)
       on conflict (brand_id, customer_ref) do update set
         email_key = coalesce(excluded.email_key, customer_identities.email_key),
         phone_key = coalesce(excluded.phone_key, customer_identities.phone_key),
         updated_at = now()`,
      [brandId, JSON.stringify(rows.slice(i, i + 2000).map((r) => ({ ref: r.ref, source: r.source, email_key: r.emailKey, phone_key: r.phoneKey })))],
      db,
    );
  }
}

export type PeopleStats = {
  /** Customer records with orders: shop records and guest checkouts. */
  records: number;
  /** People they belong to. */
  people: number;
  /** Records folded into another record's person. */
  merged: number;
  /** People with more than one record. */
  multiRecordPeople: number;
  /** Merged records that matched on email, and on phone alone. */
  byEmail: number;
  byPhone: number;
  /** Guest checkouts now counted with a known customer. */
  guestOrdersMatched: number;
  /** Records with no email or phone key: they can't be matched, only counted alone. */
  withoutKeys: number;
};

/**
 * Re-groups every record of the brand into people and points each order at
 * its person. Run before the customer scores, after each order sync.
 */
export async function resolvePeople(brandId: string, db?: Queryable): Promise<PeopleStats> {
  // Every customer on an order has a record, with keys or without.
  await query(
    `insert into customer_identities (brand_id, customer_ref, source)
     select distinct o.brand_id, o.customer_ref, case when o.customer_ref like 'email:%' then 'guest' else 'shopify' end
       from orders o where o.brand_id = $1 and o.customer_ref is not null
     on conflict (brand_id, customer_ref) do nothing`,
    [brandId],
    db,
  );
  const rows = await query<{ customer_ref: string; source: string; email_key: string | null; phone_key: string | null; person_ref: string | null }>(
    `select customer_ref, source, email_key, phone_key, person_ref from customer_identities where brand_id = $1`,
    [brandId],
    db,
  );
  const records: IdentityRecord[] = rows.map((r) => ({ ref: r.customer_ref, source: r.source, emailKey: r.email_key, phoneKey: r.phone_key }));
  const person = groupPeople(records);
  const changed = rows.filter((r) => r.person_ref !== person.get(r.customer_ref)).map((r) => ({ ref: r.customer_ref, person: person.get(r.customer_ref)! }));
  for (let i = 0; i < changed.length; i += 5000) {
    const chunk = JSON.stringify(changed.slice(i, i + 5000));
    await query(
      `update customer_identities ci set person_ref = r.person
         from jsonb_to_recordset($2::jsonb) as r(ref text, person text)
        where ci.brand_id = $1 and ci.customer_ref = r.ref`,
      [brandId, chunk],
      db,
    );
    await query(
      `update orders o set person_ref = r.person
         from jsonb_to_recordset($2::jsonb) as r(ref text, person text)
        where o.brand_id = $1 and o.customer_ref = r.ref and o.person_ref is distinct from r.person`,
      [brandId, chunk],
      db,
    );
  }
  return peopleStats(brandId, db);
}

/** How records group into people, for the Customer base page and the data checks. */
export async function peopleStats(brandId: string, db?: Queryable): Promise<PeopleStats> {
  const row = await queryOne<Record<keyof PeopleStats, number>>(
    `with ci as (select * from customer_identities where brand_id = $1 and person_ref is not null),
          sizes as (select person_ref, count(*) as n from ci group by person_ref),
          merged as (
            select m.*, exists (select 1 from ci o where o.person_ref = m.person_ref and o.customer_ref <> m.customer_ref
                                  and o.email_key = m.email_key) as on_email
              from ci m where m.customer_ref <> m.person_ref)
     select (select count(*) from ci)::int as records,
            (select count(*) from sizes)::int as people,
            (select count(*) from merged)::int as merged,
            (select count(*) from sizes where n > 1)::int as "multiRecordPeople",
            (select count(*) from merged where on_email)::int as "byEmail",
            (select count(*) from merged where not on_email)::int as "byPhone",
            (select count(*) from orders o where o.brand_id = $1 and o.customer_ref like 'email:%' and o.person_ref not like 'email:%')::int as "guestOrdersMatched",
            (select count(*) from ci where email_key is null and phone_key is null)::int as "withoutKeys"`,
    [brandId],
    db,
  );
  return row as PeopleStats;
}
