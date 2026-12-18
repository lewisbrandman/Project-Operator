import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { enqueueJob } from "@/lib/jobs";

/** Queues the nightly sync for every connected shop. Called once a day by a cron. */
export async function GET(request: NextRequest) {
  const secret = env().CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(header, `Bearer ${secret}`)) return new NextResponse("Unauthorized", { status: 401 });
  const id = await enqueueJob("nightly");
  return NextResponse.json({ queued: id });
}
