/**
 * Brand tags: who a brand dresses and what it makes. Set when a brand is set
 * up (Settings > Brand). A shared directory entry shows to a brand when, in
 * each group the entry is tagged in, it shares a tag with the brand.
 */
export const FOR_TAGS = { men: "Men", women: "Women", kids: "Kids" } as const;
export const MAKES_TAGS = {
  apparel: "Apparel",
  knitwear: "Knitwear",
  denim: "Denim",
  activewear: "Activewear",
  outerwear: "Outerwear",
  swimwear: "Swimwear",
  headwear: "Headwear",
  footwear: "Footwear",
  accessories: "Accessories",
  licensed: "Licensed sports",
} as const;
export type ForTag = keyof typeof FOR_TAGS;
export type MakesTag = keyof typeof MAKES_TAGS;
export type Tag = ForTag | MakesTag;

export const isForTag = (t: string): t is ForTag => t in FOR_TAGS;
export const isMakesTag = (t: string): t is MakesTag => t in MAKES_TAGS;
export const isTag = (t: string): t is Tag => isForTag(t) || isMakesTag(t);

export const tagLabel = (t: string) => (isForTag(t) ? FOR_TAGS[t] : isMakesTag(t) ? MAKES_TAGS[t] : t);

/** Known tags only, deduplicated, in the order above. */
export function cleanTags(tags: readonly string[]): Tag[] {
  const set = new Set(tags.map((t) => t.trim().toLowerCase()));
  return [...Object.keys(FOR_TAGS), ...Object.keys(MAKES_TAGS)].filter((t) => set.has(t)) as Tag[];
}

/** True when an entry suits a brand: no group the entry is tagged in may be left unshared. */
export function suits(entry: { forTags: readonly string[]; makesTags: readonly string[] }, brandTags: readonly string[]): boolean {
  const brandFor = brandTags.filter(isForTag);
  const brandMakes = brandTags.filter(isMakesTag);
  const forOk = !entry.forTags.length || !brandFor.length || entry.forTags.some((t) => brandFor.includes(t as ForTag));
  const makesOk = !entry.makesTags.length || !brandMakes.length || entry.makesTags.some((t) => brandMakes.includes(t as MakesTag));
  return forOk && makesOk;
}

/** "Men · Apparel · Knitwear". */
export const tagLine = (tags: readonly string[]) => cleanTags(tags).map(tagLabel).join(" · ");
