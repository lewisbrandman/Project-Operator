import { after } from "next/server";
import { query, queryOne, type Queryable } from "./db";

/**
 * Slow summaries kept in the database, so a page opens at once on any server.
 *
 * - No copy yet: works it out now and keeps it.
 * - A copy older than maxAgeMs, or made for another version (another day, the
 *   demo moved, settings changed): shows the copy and works out a fresh one
 *   after the page has answered.
 *
 * Dates survive the round trip.
 */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const revive = (_: string, v: unknown) => (typeof v === "string" && ISO.test(v) ? new Date(v) : v);

const running = new Map<string, Promise<unknown>>();

async function refresh<T>(brandId: string, key: string, version: string, compute: () => Promise<T>, db?: Queryable): Promise<T> {
  const id = `${brandId}|${key}|${version}`;
  const already = running.get(id);
  if (already) return already as Promise<T>;
  const work = (async () => {
    const data = await compute();
    await query(
      `insert into page_cache (brand_id, key, version, data, computed_at) values ($1, $2, $3, $4, now())
       on conflict (brand_id, key) do update set version = excluded.version, data = excluded.data, computed_at = excluded.computed_at`,
      [brandId, key, version, JSON.stringify(data)],
      db,
    );
    return data;
  })().finally(() => running.delete(id));
  running.set(id, work);
  return work;
}

export async function cached<T>(
  brandId: string,
  key: string,
  compute: () => Promise<T>,
  options: { version: string; maxAgeMs: number; db?: Queryable },
): Promise<T> {
  const row = await queryOne<{ version: string; data: string; computed_at: Date }>(
    `select version, data, computed_at from page_cache where brand_id = $1 and key = $2`,
    [brandId, key],
    options.db,
  );
  if (!row) return refresh(brandId, key, options.version, compute, options.db);
  const stale = row.version !== options.version || Date.now() - new Date(row.computed_at).getTime() > options.maxAgeMs;
  if (stale) {
    const later = () => refresh(brandId, key, options.version, compute, options.db).catch((e) => console.error(`page cache ${key}:`, e));
    try {
      after(later);
    } catch {
      // Outside a request (a script, a job): refresh without holding up the caller.
      void later();
    }
  }
  return JSON.parse(row.data, revive) as T;
}

/** Works a summary out again now and keeps it (after new data, or to warm it). */
export function recompute<T>(brandId: string, key: string, compute: () => Promise<T>, options: { version: string; db?: Queryable }) {
  return refresh(brandId, key, options.version, compute, options.db);
}

export async function clearPageCache(brandId: string, db?: Queryable) {
  await query(`delete from page_cache where brand_id = $1`, [brandId], db);
}
