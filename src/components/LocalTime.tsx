"use client";

import { useEffect, useState } from "react";

const options = { hour: "numeric", minute: "2-digit" } as const;

/**
 * A time shown in the viewer's own time zone. The first render, on the server
 * and again in the browser before it takes over, uses one fixed zone so both
 * print the same text; the viewer's zone replaces it once the page is live.
 */
export function LocalTime({ iso, zone = "America/Toronto" }: { iso: string; zone?: string }) {
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => setLocal(new Date(iso).toLocaleTimeString("en-US", options)), [iso]);
  return <time dateTime={iso}>{local ?? new Date(iso).toLocaleTimeString("en-US", { ...options, timeZone: zone })}</time>;
}
