"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { hrefWith } from "./RegionSelect";

type Option = { code: string; name: string };

/**
 * A time frame picker: preset frames reload at once; "Custom dates" shows two dates and Apply.
 * Other filters in `keep` stay as they are.
 */
export function PeriodSelect({
  periods,
  value,
  from,
  to,
  max,
  anchor,
  keep = {},
}: {
  periods: readonly Option[];
  value: string;
  from: string;
  to: string;
  max: string;
  anchor?: string;
  keep?: Record<string, string>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [custom, setCustom] = useState(value === "custom");
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  const go = (params: Record<string, string>) => router.push(hrefWith(pathname, { ...keep, ...params }, anchor), { scroll: false });

  return (
    <span className="period-picker">
      <select
        className="region-select"
        aria-label="Time frame"
        value={custom ? "custom" : value}
        onChange={(e) => {
          const code = e.target.value;
          if (code === "custom") return setCustom(true);
          setCustom(false);
          go(code === periods[0]?.code ? {} : { period: code });
        }}
      >
        {periods.map((p) => (
          <option key={p.code} value={p.code}>
            {p.name}
          </option>
        ))}
        <option value="custom">Custom dates</option>
      </select>
      {custom && (
        <form
          className="period-custom"
          onSubmit={(e) => {
            e.preventDefault();
            if (start && end) go({ period: "custom", from: start, to: end });
          }}
        >
          <input type="date" aria-label="From" value={start} max={end || max} required onChange={(e) => setStart(e.target.value)} />
          <span className="muted">to</span>
          <input type="date" aria-label="To" value={end} min={start} max={max} required onChange={(e) => setEnd(e.target.value)} />
          <button type="submit" className="btn small">
            Apply
          </button>
        </form>
      )}
    </span>
  );
}
