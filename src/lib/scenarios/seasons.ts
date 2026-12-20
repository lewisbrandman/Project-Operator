import { DRIVER, fmtDriver, ordered, type DriverId, type Measured } from "./model";

/**
 * Fashion seasons: Spring/Summer from February to July, Fall/Winter from
 * August to January, named by the year they start ("SS26", "FW25"). The best
 * and worst case of each assumption is how its best and worst recent seasons
 * actually went, so the hatched band says "if next weeks go like our best or
 * worst season did".
 */
export type Season = { key: string; start: Date; end: Date };

const SS_MONTH = 1; // February, 0-based
const FW_MONTH = 7; // August

export function seasonOf(date: Date): Season {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  if (m >= SS_MONTH && m < FW_MONTH) return make("SS", y);
  return m >= FW_MONTH ? make("FW", y) : make("FW", y - 1);
}

function make(kind: "SS" | "FW", year: number): Season {
  const start = new Date(Date.UTC(year, kind === "SS" ? SS_MONTH : FW_MONTH, 1));
  const end = new Date(Date.UTC(kind === "SS" ? year : year + 1, kind === "SS" ? FW_MONTH : SS_MONTH, 1));
  return { key: `${kind}${String(year).slice(-2)}`, start, end };
}

/** The last `count` seasons that ended on or before `now`, oldest first. */
export function pastSeasons(now: Date, count: number): Season[] {
  const out: Season[] = [];
  let s = seasonOf(now);
  for (let i = 0; i < count; i++) {
    s = seasonOf(new Date(s.start.getTime() - 86_400_000));
    out.unshift(s);
  }
  return out;
}

export type SeasonValue = { season: string; value: number };

/** At least this many seasons before their range replaces the weekly-swing range. */
export const MIN_SEASONS = 2;

/**
 * Worst and best from past seasons. Each season's value is compared with the
 * average season: the worst case moves today's measure as far as the worst
 * season fell from that average, the best case as far as the best season rose
 * above it. Today stays the base, and the band is as wide as seasons have
 * actually swung.
 */
export function fromSeasons(id: DriverId, value: number | null, seasons: SeasonValue[], fallback: Measured): Measured {
  if (value === null) return fallback;
  if (seasons.length < MIN_SEASONS) {
    return { ...fallback, seasons, basis: `${fallback.basis}. ${seasons.length ? "Only one past season measured" : "No past season measured yet"}` };
  }
  const def = DRIVER[id];
  const mean = seasons.reduce((a, b) => a + b.value, 0) / seasons.length;
  const sorted = [...seasons].sort((a, b) => a.value - b.value);
  const low = sorted[0]!;
  const high = sorted[sorted.length - 1]!;
  const [worstSeason, bestSeason] = def.higherIsBetter ? [low, high] : [high, low];
  const worst = value + (worstSeason.value - mean);
  const best = value + (bestSeason.value - mean);
  const show = (v: number) => fmtDriver(def, v, { signed: id.startsWith("growth") });
  return {
    value,
    ...ordered(def, { worst, base: value, best }),
    seasons,
    basis: `Worst and best: today, moved as far as ${worstSeason.season} (${show(worstSeason.value)}) and ${bestSeason.season} (${show(bestSeason.value)}) were from the average of ${seasons.length} seasons`,
  };
}
