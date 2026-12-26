/**
 * Time frames for the Hub's best sellers. Preset frames are whole weeks, Monday to Sunday,
 * ending last Sunday, so a frame never holds a half-finished week ("1 month" is 4 weeks,
 * "3 months" 13, "6 months" 26, "12 months" 52, as a retail calendar counts them).
 * A custom frame is any two dates, both days included. Dates are UTC, as the database counts them.
 */
export const PERIODS = [
  { code: "1w", name: "1 week", weeks: 1 },
  { code: "2w", name: "2 weeks", weeks: 2 },
  { code: "1m", name: "1 month", weeks: 4 },
  { code: "3m", name: "3 months", weeks: 13 },
  { code: "6m", name: "6 months", weeks: 26 },
  { code: "12m", name: "12 months", weeks: 52 },
] as const;

export const DEFAULT_PERIOD = "1w";
/** The longest custom frame: three years. */
export const MAX_CUSTOM_DAYS = 1096;

export type Period = {
  code: string;
  name: string;
  /** First day, YYYY-MM-DD, included. */
  from: string;
  /** Last day, YYYY-MM-DD, included. */
  to: string;
  days: number;
};

const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function parseDay(s: string | undefined): number | null {
  if (!s || !DATE.test(s)) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(ms) || iso(ms) !== s ? null : ms;
}

/** Midnight UTC on the Monday of the week holding `now`. */
function thisMonday(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
}

/** The frame a page's search params ask for; anything unreadable falls back to 1 week. */
export function resolvePeriod(sp: { period?: string; from?: string; to?: string }, now = new Date()): Period {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (sp.period === "custom") {
    let from = parseDay(sp.from);
    let to = parseDay(sp.to);
    if (from !== null && to !== null) {
      if (from > to) [from, to] = [to, from];
      to = Math.min(to, today);
      from = Math.max(Math.min(from, to), to - (MAX_CUSTOM_DAYS - 1) * DAY);
      return { code: "custom", name: "Custom", from: iso(from), to: iso(to), days: Math.round((to - from) / DAY) + 1 };
    }
  }
  const preset = PERIODS.find((p) => p.code === sp.period) ?? PERIODS.find((p) => p.code === DEFAULT_PERIOD)!;
  const end = thisMonday(now);
  return { code: preset.code, name: preset.name, from: iso(end - preset.weeks * 7 * DAY), to: iso(end - DAY), days: preset.weeks * 7 };
}

/** "Dec 14 to Dec 20", with years when the frame crosses one or isn't this year. */
export function periodLabel(p: Period, now = new Date()): string {
  const fy = p.from.slice(0, 4);
  const ty = p.to.slice(0, 4);
  const years = fy !== ty || ty !== String(now.getUTCFullYear());
  const fmt = (s: string) =>
    new Date(`${s}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(years ? { year: "numeric" } : {}), timeZone: "UTC" });
  return p.from === p.to ? fmt(p.from) : `${fmt(p.from)} to ${fmt(p.to)}`;
}

/** The search params that keep a frame, for links that change something else. */
export function periodParams(p: Period): Record<string, string> {
  if (p.code === "custom") return { period: "custom", from: p.from, to: p.to };
  return p.code === DEFAULT_PERIOD ? {} : { period: p.code };
}
