import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "./env";

declare global {
  // eslint-disable-next-line no-var
  var __operatorPool: Pool | undefined;
}

/** One pool per process; reused across hot reloads in development. */
export function pool(): Pool {
  if (!globalThis.__operatorPool) {
    globalThis.__operatorPool = new Pool({ connectionString: env().DATABASE_URL, max: 10 });
  }
  return globalThis.__operatorPool;
}

export type Queryable = Pick<PoolClient, "query">;

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  db: Queryable = pool(),
): Promise<T[]> {
  const result = await db.query<T>(sql, params);
  return result.rows;
}

export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  db: Queryable = pool(),
): Promise<T | undefined> {
  const rows = await query<T>(sql, params, db);
  return rows[0];
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (globalThis.__operatorPool) {
    await globalThis.__operatorPool.end();
    globalThis.__operatorPool = undefined;
  }
}
