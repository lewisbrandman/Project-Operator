const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const fmtMoney = (n: number) => money.format(n);
export const fmtInt = (n: number) => integer.format(n);
/** Money in a headline: $940, $31.8K, $1.93M. */
export const fmtMoneyShort = (n: number) => {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
  return `${sign}${money.format(a)}`;
};
export const fmt1 = (n: number) => oneDecimal.format(n);
/** A share as a whole percent; a small but real share reads "<1%", not "0%". */
export const fmtPct = (n: number) => (n > 0 && n < 0.005 ? "<1%" : n < 0 && n > -0.005 ? "-<1%" : `${Math.round(n * 100)}%`);
/** Weeks of cover; past a year it reads "52+ wk", since the exact number means nothing there. */
export const fmtCover = (weeks: number) => (weeks >= 52 ? "52+ wk" : `${oneDecimal.format(weeks)} wk`);

export function fmtDelta(current: number, previous: number): { text: string; dir: "up" | "down" | "" } {
  if (!previous) return { text: current ? "No sales the week before" : "No sales either week", dir: "" };
  const change = (current - previous) / previous;
  const pct = Math.round(change * 100);
  return { text: `${pct >= 0 ? "+" : ""}${pct}% on prior week`, dir: pct > 0 ? "up" : pct < 0 ? "down" : "" };
}

/** Weeks of cover status, as the design's dots: green 4+ weeks, amber 2 to 4, red under 2. */
export function coverStatus(weeks: number | null): "good" | "warn" | "bad" | "" {
  if (weeks === null) return "";
  if (weeks >= 4) return "good";
  if (weeks >= 2) return "warn";
  return "bad";
}

export function fmtDate(d: Date | string) {
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
