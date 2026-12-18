/**
 * The hub shows every product lying flat, on its own, with no model: it is the quickest
 * picture to read in a table or a ranking. Brands name their photos differently, so a flat
 * photo is found by its file name or its alt text. When a product has none, its featured
 * photo stands in.
 */

export type ProductImage = { url: string; alt?: string | null };

/** "https://cdn.shopify.com/s/files/1/x/files/MT0200706-WHITE_F1.webp?v=1" → "MT0200706-WHITE_F1.webp" */
export function fileName(url: string) {
  const last = url.split(/[?#]/)[0]!.split("/").pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

const FLAT_FILE: RegExp[] = [
  // "STYLE-COLOUR_F1.jpg", sometimes with a counter or upload id after it: the flat front. _F2 is a fabric close-up.
  /_F1(?:_[0-9a-f-]+)?\.[a-z0-9]+$/i,
  // Words photographers and product systems use for a product shot on its own.
  /(?:^|[-_ .])(?:flat[-_ ]?lay|flat|lay[-_ ]?down|lay[-_ ]?flat|ghost|packshot|pack[-_ ]shot|still[-_ ]?life)(?=[-_ .\d]|$)/i,
];
const FLAT_ALT = /\b(?:flat[- ]?lay|laid flat|lying flat|lay[- ]?down|ghost mannequin|packshot|still life)\b/i;

export function isFlatImage(image: ProductImage) {
  const name = fileName(image.url);
  return FLAT_FILE.some((re) => re.test(name)) || (!!image.alt && FLAT_ALT.test(image.alt));
}

/** The first flat photo of a product, or null when it has none. */
export function flatImage(images: ProductImage[]): string | null {
  return images.find(isFlatImage)?.url ?? null;
}

/** The photo the hub shows: the flat one, else the featured one, else the first. */
export function hubImage(images: ProductImage[], featured?: string | null): string | null {
  return flatImage(images) ?? featured ?? images[0]?.url ?? null;
}
