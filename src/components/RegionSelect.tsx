"use client";

import { usePathname, useRouter } from "next/navigation";

/** The page's address with `params`, keeping the reader at `anchor`. Empty values are left out. */
export function hrefWith(pathname: string, params: Record<string, string | null | undefined>, anchor?: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return `${pathname}${s ? `?${s}` : ""}${anchor ? `#${anchor}` : ""}`;
}

/**
 * A region picker that reloads the page for the region, keeping the reader at `anchor`
 * and any other filters in `keep`.
 */
export function RegionSelect({
  regions,
  value,
  anchor,
  keep = {},
}: {
  regions: { code: string; name: string }[];
  value: string | null;
  anchor?: string;
  keep?: Record<string, string>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <select
      className="region-select"
      aria-label="Region"
      value={value ?? ""}
      onChange={(e) => router.push(hrefWith(pathname, { region: e.target.value, ...keep }, anchor), { scroll: false })}
    >
      <option value="">Everywhere</option>
      {regions.map((r) => (
        <option key={r.code} value={r.code}>
          {r.name}
        </option>
      ))}
    </select>
  );
}
