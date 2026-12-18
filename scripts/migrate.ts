import "./_env";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Applies db/migrations/*.sql in name order, each once, each in its own
 * transaction. Usage: npm run db:migrate
 */
export async function migrate(databaseUrl = process.env.DATABASE_URL, log = console.log) {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`,
    );
    const applied = new Set(
      (await client.query<{ version: string }>(`select version from schema_migrations`)).rows.map((r) => r.version),
    );
    const dir = path.resolve(__dirname, "../db/migrations");
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(path.join(dir, file), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query(`insert into schema_migrations (version) values ($1)`, [file]);
        await client.query("commit");
        log(`applied ${file}`);
      } catch (error) {
        await client.query("rollback");
        throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  migrate().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
