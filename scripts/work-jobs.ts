import "./_env";
import { closePool } from "../src/lib/db";
import { jobHandlers } from "../src/lib/handlers";
import { runJobs } from "../src/lib/jobs";

/** Local job worker: npm run jobs:work. Polls every five seconds until stopped. */
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

async function main() {
  console.log("Job worker started. Ctrl+C to stop.");
  while (!stopping) {
    const results = await runJobs(jobHandlers, { limit: 25 });
    for (const r of results) console.log(`${r.ok ? "done  " : "failed"} ${r.kind} #${r.id}${r.error ? `: ${r.error}` : ""}`);
    if (results.length === 0) await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  await closePool();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
