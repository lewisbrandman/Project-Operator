import type { Region } from "./types";

const CA: Record<string, string> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador",
  NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island",
  QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
};
const US: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "Washington, DC", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
const COUNTRIES: Record<string, string> = {
  CA: "Canada", US: "United States", GB: "United Kingdom", FR: "France", DE: "Germany", AU: "Australia", MX: "Mexico",
};

/** Regions a brand merchandises to, besides Everywhere: 23 regions, 24 choices in all. */
export const REGION_TARGET = 23;

/**
 * Residents in millions (rounded 2024-25 estimates), to rank the biggest
 * markets in the countries a brand sells in. Regions with no sales yet are
 * taken from here, largest first, so their shells are ready when sales come.
 */
const POPULATION: Record<string, number> = {
  "US-CA": 39.4, "US-TX": 31.3, "US-FL": 23.4, "US-NY": 19.9, "US-PA": 13.1, "US-IL": 12.7, "US-OH": 11.9,
  "US-GA": 11.2, "US-NC": 11.0, "US-MI": 10.1, "US-NJ": 9.5, "US-VA": 8.8, "US-WA": 8.0, "US-AZ": 7.6,
  "US-TN": 7.2, "US-MA": 7.1, "US-IN": 6.9, "US-MD": 6.3, "US-MO": 6.2, "US-WI": 6.0, "US-CO": 6.0,
  "US-MN": 5.8, "US-SC": 5.5, "US-AL": 5.2, "US-LA": 4.6, "US-KY": 4.6, "US-OR": 4.3, "US-OK": 4.1,
  "US-CT": 3.7, "US-UT": 3.5, "US-NV": 3.3, "US-IA": 3.2, "US-AR": 3.1, "US-KS": 3.0, "US-DC": 0.7,
  "CA-ON": 16.1, "CA-QC": 9.0, "CA-BC": 5.7, "CA-AB": 4.9, "CA-MB": 1.5, "CA-SK": 1.2, "CA-NS": 1.1,
  "CA-NB": 0.85, "CA-NL": 0.54, "CA-PE": 0.18,
};

/** Residents in millions, or 0 when not on the list. */
export const residents = (code: string) => POPULATION[code] ?? 0;

/** Provinces and states of these countries, most residents first. */
export function largestMarkets(countries: Iterable<string>): string[] {
  const wanted = new Set(countries);
  return Object.entries(POPULATION)
    .filter(([code]) => wanted.has(code.split("-")[0]!))
    .sort((a, b) => b[1] - a[1])
    .map(([code]) => code);
}

/**
 * Which codes to add as regions: every store's province first, then the
 * places that sell most, then the biggest markets, until there are `target`
 * regions. Codes an existing region already covers are skipped.
 */
export function regionsToAdd(args: {
  existing: Region[];
  storeCodes: string[];
  bySales: string[];
  target?: number;
}): string[] {
  const target = args.target ?? REGION_TARGET;
  const covered = new Set(args.existing.flatMap((r) => [r.code, ...r.matches]));
  const add: string[] = [];
  const take = (code: string) => {
    if (covered.has(code)) return;
    covered.add(code);
    add.push(code);
  };
  for (const code of args.storeCodes) take(code);
  const countries = new Set([...args.storeCodes, ...args.bySales].map((c) => c.split("-")[0]!));
  for (const code of [...args.bySales, ...largestMarkets(countries)]) {
    if (args.existing.length + add.length >= target) break;
    // Whole countries are only regions when a store has no province.
    if (code.includes("-")) take(code);
  }
  return add;
}

/** "CA-ON" from a country and a subdivision such as "ON" or "CA-ON"; the country alone when there is none. */
export function regionCode(country: string | null | undefined, subdivision?: string | null): string | null {
  const c = country?.trim().toUpperCase();
  if (!c || !/^[A-Z]{2}$/.test(c)) return null;
  const s = subdivision?.trim().toUpperCase().replace(/^[A-Z]{2}-/, "");
  return s && /^[A-Z0-9]{1,3}$/.test(s) ? `${c}-${s}` : c;
}

export function regionName(code: string): string {
  const [country, sub] = code.split("-");
  if (!sub) return COUNTRIES[country!] ?? country!;
  const table = country === "CA" ? CA : country === "US" ? US : {};
  return table[sub] ?? code;
}

/** The brand's region for a sale or a shopper: an exact province match first, then the whole country. */
export function regionFor(code: string | null | undefined, regions: Region[]): Region | null {
  if (!code) return null;
  const exact = regions.find((r) => r.matches.includes(code));
  if (exact) return exact;
  const country = code.split("-")[0]!;
  return regions.find((r) => r.matches.includes(country)) ?? null;
}

/** One region per province or state that has a store, or a country when the store has no province. */
export function regionsFromCodes(codes: (string | null)[]): Region[] {
  const unique = [...new Set(codes.filter((c): c is string => !!c))].sort();
  return unique.map((code) => ({ code, name: regionName(code), matches: [code] }));
}
