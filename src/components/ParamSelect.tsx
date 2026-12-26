"use client";

import { usePathname, useRouter } from "next/navigation";
import { hrefWith } from "./RegionSelect";

/** A select that reloads the page with `name` set to the choice, keeping the other filters in `keep`. */
export function ParamSelect({
  name,
  label,
  value,
  options,
  all,
  keep = {},
}: {
  name: string;
  label: string;
  value: string | null;
  options: { value: string; label: string }[];
  all: string;
  keep?: Record<string, string>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <select
      className="region-select"
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => router.push(hrefWith(pathname, { ...keep, [name]: e.target.value }), { scroll: false })}
    >
      <option value="">{all}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
