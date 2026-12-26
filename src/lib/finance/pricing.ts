import raw from "./pricing-ladder.json";
import cash from "./no-borrowing.json";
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


/**
 * For brands with enough cash to need no loan: what idle cash earns instead, and what
 * cash-rich apparel and footwear companies do with theirs. Public figures, each with its
 * source (the research thread's disclosed-terms.json, "no_borrowing").
 */
export type CashYield = { what: string; value: string; asOf: string | null; source: string | null };
export type CashRichCompany = { company: string; cash: string; asOf: string | null; debt: string | null; backstop: string | null; uses: string[]; detail: string | null; source: string | null };

function loadCash() {
  const r = cash as { what_idle_cash_earns?: unknown[]; companies?: unknown[]; pattern?: Record<string, unknown> };
  const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
  const yields = (r.what_idle_cash_earns ?? []).flatMap((v): CashYield[] => {
    const o = obj(v);
    const what = o && str(o.what);
    const value = o && str(o.value, 20);
    return o && what && value ? [{ what, value, asOf: str(o.as_of, 60), source: safeUrl(o.source) }] : [];
  });
  const companies = (r.companies ?? []).flatMap((v): CashRichCompany[] => {
    const o = obj(v);
    const company = o && str(o.company, 80);
    const c = o && str(o.cash, 60);
    if (!o || !company || !c) return [];
    const uses = Array.isArray(o.uses) ? o.uses.filter((u): u is string => typeof u === "string").map((u) => u.slice(0, 40)) : [];
    return [{ company, cash: c, asOf: str(o.as_of, 10), debt: str(o.debt, 80), backstop: str(o.backstop, 120), uses, detail: str(o.detail), source: safeUrl(o.source) }];
  });
  const p = r.pattern ?? {};
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return { yields, companies, read: num(p.companies_read), noBorrowings: num(p.report_no_borrowings), unusedLine: num(p.keep_an_unused_credit_line) };
}

export const NO_BORROWING = loadCash();
