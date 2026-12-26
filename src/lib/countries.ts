/** A country's English name from its two-letter code: "PE" is "Peru". */
const NAMES = new Intl.DisplayNames(["en"], { type: "region" });
export function countryName(code: string | null | undefined): string | null {
  if (!code) return null;
  try {
    return NAMES.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Where apparel brands are based, for a brand's home country. */
export const HOME_COUNTRIES = ["CA", "US", "GB", "FR", "IT", "DE", "ES", "PT", "NL", "SE", "DK", "CH", "AU", "NZ", "JP", "KR", "MX", "BR"]
  .map((code) => ({ code, name: countryName(code)! }))
  .sort((a, b) => (a.code === "CA" || a.code === "US" ? -1 : b.code === "CA" || b.code === "US" ? 1 : a.name.localeCompare(b.name)));
