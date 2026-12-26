"use client";

import { usePathname, useRouter } from "next/navigation";

/** A region picker that reloads the page for the region, keeping the reader at `anchor`. */
export function RegionSelect({ regions, value, anchor }: { regions: { code: string; name: string }[]; value: string | null; anchor?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <select
      className="region-select"
      aria-label="Region"
      value={value ?? ""}
      onChange={(e) => {
        const code = e.target.value;
        router.push(`${pathname}${code ? `?region=${encodeURIComponent(code)}` : ""}${anchor ? `#${anchor}` : ""}`, { scroll: false });
      }}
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
