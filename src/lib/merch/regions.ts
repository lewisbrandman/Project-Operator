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
