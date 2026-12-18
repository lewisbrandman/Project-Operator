import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { jobHandlers } from "@/lib/handlers";
import { runJobs } from "@/lib/jobs";

export const maxDuration = 300;

/** Runs due background jobs. Called by a cron with `Authorization: Bearer <CRON_SECRET>`. */
export async function GET(request: NextRequest) {
  const secret = env().CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(header, `Bearer ${secret}`)) return new NextResponse("Unauthorized", { status: 401 });
  const results = await runJobs(jobHandlers, { limit: 25 });
  return NextResponse.json({ ran: results.length, results });
}
