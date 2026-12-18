import { query, queryOne, type Queryable } from "./db";

/**
 * A small durable job queue in Postgres. Jobs are claimed with
 * `for update skip locked`, so several workers (or overlapping cron ticks)
 * never run the same job twice at once. Failed jobs retry with backoff.
 */

export type Job = {
  id: string;
  brand_id: string | null;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
};

export type JobHandler = (job: Job) => Promise<void>;

export async function enqueueJob(
  kind: string,
  payload: Record<string, unknown> = {},
  opts: { brandId?: string | null; runAt?: Date; maxAttempts?: number } = {},
  db?: Queryable,
) {
  const row = await queryOne<{ id: string }>(
    `insert into jobs (brand_id, kind, payload, run_at, max_attempts) values ($1, $2, $3, $4, $5) returning id`,
    [opts.brandId ?? null, kind, JSON.stringify(payload), opts.runAt ?? new Date(), opts.maxAttempts ?? 5],
    db,
  );
  return row!.id;
}

async function claimJob(): Promise<Job | undefined> {
  // A job stuck in "running" for 15 minutes is assumed dead and becomes claimable again.
  return queryOne<Job>(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1, updated_at = now()
      where id = (
        select id from jobs
         where (status = 'queued' and run_at <= now())
            or (status = 'running' and locked_at < now() - interval '15 minutes')
         order by run_at
         limit 1
         for update skip locked)
      returning id, brand_id, kind, payload, attempts, max_attempts`,
  );
}

export async function runJobs(handlers: Record<string, JobHandler>, opts: { limit?: number } = {}) {
  const limit = opts.limit ?? 20;
  const results: { id: string; kind: string; ok: boolean; error?: string }[] = [];
  for (let i = 0; i < limit; i++) {
    const job = await claimJob();
    if (!job) break;
    const handler = handlers[job.kind];
    try {
      if (!handler) throw new Error(`No handler for job kind "${job.kind}"`);
      await handler(job);
      await query(`update jobs set status = 'done', updated_at = now(), last_error = null where id = $1`, [job.id]);
      results.push({ id: job.id, kind: job.kind, ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const giveUp = job.attempts >= job.max_attempts;
      const backoffSeconds = Math.min(3600, 30 * 2 ** (job.attempts - 1));
      await query(
        `update jobs set status = $2, last_error = $3, run_at = now() + make_interval(secs => $4::int), updated_at = now()
          where id = $1`,
        [job.id, giveUp ? "failed" : "queued", message, backoffSeconds],
      );
      results.push({ id: job.id, kind: job.kind, ok: false, error: message });
    }
  }
  return results;
}
