import raw from "./pricing-ladder.json";
import { safeUrl } from "../directory";

/**
 * What apparel and retail companies really pay to borrow, read from their own filings
 * and press releases by the research thread (db/directory/disclosed-terms.json,
 * "pricing_ladder"). Public figures only; each example links to its source.
 */
export type PricingRow = {
  type: string;
  margin: string;
  allIn: string | null;
  examples: { who: string; what: string; source: string | null }[];
};

const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function load(): { rows: PricingRow[]; asOf: string | null; sofr: string | null; corra: string | null } {
  const r = raw as { base_rates?: Record<string, unknown>; rows?: unknown[] };
  const rows = (r.rows ?? []).flatMap((row): PricingRow[] => {
    if (!row || typeof row !== "object") return [];
    const o = row as Record<string, unknown>;
    const type = str(o.type);
    const margin = str(o.margin);
    if (!type || !margin) return [];
    const examples = (Array.isArray(o.examples) ? o.examples : []).flatMap((e) => {
      if (!e || typeof e !== "object") return [];
      const x = e as Record<string, unknown>;
      const who = str(x.who, 80);
      const what = str(x.what);
      return who && what ? [{ who, what, source: safeUrl(x.source) }] : [];
    });
    return [{ type, margin, allIn: str(o.all_in_today), examples }];
  });
  const b = r.base_rates ?? {};
  return { rows, asOf: str(b.as_of, 10), sofr: str(b.SOFR, 10), corra: str(b.CORRA, 10) };
}

export const PRICING = load();
