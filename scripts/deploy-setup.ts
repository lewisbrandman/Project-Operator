import { spawnSync } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { hashPassword, verifyPassword } from "../src/lib/crypto";
import { migrate } from "./migrate";

/**
 * Runs before each build on the host (npm run vercel-build):
 * 1. applies new migrations;
 * 2. on a brand-new database, loads the Psycho Bunny demo (made-up numbers on
 *    the real catalog), unless DEMO_SEED=0;
 * 3. keeps the demo sign-in's password equal to DEMO_PASSWORD, so changing that
 *    setting and redeploying changes the password.
 * Migrations and the seed use the direct connection when the host gives one
 * (Neon's DATABASE_URL_UNPOOLED), since a pooler is meant for short queries.
 */
const DEMO_EMAIL = "demo@operator.test";
const DEMO_BRAND = "Psycho Bunny";

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    console.log("deploy-setup: no DATABASE_URL, skipping database setup.");
    return;
  }
  await migrate(url);

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from brands`);
    if (rows[0]!.n === 0 && process.env.DEMO_SEED !== "0") {
      console.log("deploy-setup: empty database, loading the demo brand (takes a few minutes)...");
      const result = spawnSync(
        path.join(__dirname, "../node_modules/.bin/tsx"),
        [
          path.join(__dirname, "seed-demo.ts"),
          "--catalog",
          path.join(__dirname, "../db/demo/psycho-bunny.json"),
          "--brand",
          DEMO_BRAND,
          "--email",
          DEMO_EMAIL,
        ],
        { cwd: path.join(__dirname, ".."), env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      );
      // Never echo a generated password into the build log.
      const out = `${result.stdout ?? ""}${result.stderr ?? ""}`
        .split("\n")
        .filter((l) => !/password/i.test(l))
        .join("\n");
      console.log(out);
      if (result.status !== 0) throw new Error("Demo seed failed");
    }

    const password = process.env.DEMO_PASSWORD;
    if (password) {
      const user = await client.query<{ id: string; password_hash: string }>(
        `select id, password_hash from users where email = $1`,
        [DEMO_EMAIL],
      );
      const row = user.rows[0];
      if (row && !(await verifyPassword(password, row.password_hash))) {
        await client.query(`update users set password_hash = $2 where id = $1`, [row.id, await hashPassword(password)]);
        console.log(`deploy-setup: demo sign-in (${DEMO_EMAIL}) now uses DEMO_PASSWORD.`);
      }
    } else {
      console.log("deploy-setup: DEMO_PASSWORD is not set; the demo sign-in keeps its current password.");
    }

    // A demo loaded before results were tracked gets its record of what Operator did (made up, like the rest).
    const bare = await client.query<{ id: string; demo_as_of: Date | null }>(
      `select b.id, b.demo_as_of from brands b
        where b.is_demo and not exists (select 1 from allocation_runs r where r.brand_id = b.id and r.params->>'demo' = 'history')`,
    );
    for (const b of bare.rows) {
      const { seedDemoResults } = await import("./demo-results");
      const r = await seedDemoResults(b.id, b.demo_as_of ? new Date(b.demo_as_of) : new Date());
      console.log(`deploy-setup: demo results added: ${r.alternates} second-source orders, ${r.sends} list sends, ${r.runs} replenishments.`);
    }

    // A demo's regions grow to the biggest markets; the new ones get a share of its made-up online activity.
    const demos = await client.query<{ id: string; demo_as_of: Date | null }>(`select id, demo_as_of from brands where is_demo`);
    for (const b of demos.rows) {
      const { spreadDemoRegions } = await import("./demo-regions");
      const r = await spreadDemoRegions(b.id, b.demo_as_of ? new Date(b.demo_as_of) : new Date());
      if (r.regions) console.log(`deploy-setup: ${r.regions} more demo regions given ${r.orders} online orders and ${r.visits} visits.`);
    }

    const { setDemoLogo } = await import("./demo-logo");
    if (await setDemoLogo(client)) console.log("deploy-setup: demo logo set.");

    // Customer models worked out before cross-sell strength was kept get worked out again once.
    const stale = await client.query<{ id: string; demo_as_of: Date | null }>(
      `select distinct b.id, b.demo_as_of from brands b join second_order_picks p on p.brand_id = b.id where p.lift is null`,
    );
    for (const b of stale.rows) {
      const { refreshCustomerValues } = await import("../src/lib/marketing/customers");
      const t = Date.now();
      await refreshCustomerValues(b.id, b.demo_as_of ? new Date(b.demo_as_of) : new Date());
      console.log(`deploy-setup: customer model refreshed with cross-sell in ${Math.round((Date.now() - t) / 1000)} s.`);
    }

    // The shared supplier directory and capital sources, from db/directory.
    const { loadDirectoryFiles } = await import("./load-directory");
    const loaded = await loadDirectoryFiles(client);
    if (loaded.suppliers || loaded.capital) console.log(`deploy-setup: directory has ${loaded.suppliers} suppliers and ${loaded.capital} capital sources from the files.`);

    // Slow summaries worked out now, so the first visit after a deploy opens at once.
    try {
      const started = Date.now();
      // Demo dates moved to today first, so the summaries are worked out on them.
      const { keepAllDemosCurrent } = await import("../src/lib/demo-clock");
      const moved = await keepAllDemosCurrent();
      if (moved) console.log(`deploy-setup: demo moved ${moved} days to today.`);
      const { warmPageCaches } = await import("../src/lib/warm");
      await warmPageCaches();
      console.log(`deploy-setup: summaries ready in ${Math.round((Date.now() - started) / 1000)} s.`);
    } catch (error) {
      console.log("deploy-setup: could not prepare summaries now; they are worked out on first visit.", error);
    } finally {
      const { closePool } = await import("../src/lib/db");
      await closePool();
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
