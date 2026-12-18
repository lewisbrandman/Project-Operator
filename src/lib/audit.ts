import { query, type Queryable } from "./db";

export async function audit(
  entry: { brandId: string | null; actor: string; action: string; subject?: string; details?: Record<string, unknown> },
  db?: Queryable,
) {
  await query(
    `insert into audit_log (brand_id, actor, action, subject, details) values ($1, $2, $3, $4, $5)`,
    [entry.brandId, entry.actor, entry.action, entry.subject ?? null, JSON.stringify(entry.details ?? {})],
    db,
  );
}
