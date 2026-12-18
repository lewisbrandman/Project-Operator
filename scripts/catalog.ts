import { readFileSync, writeFileSync } from "node:fs";
import { flatImage, hubImage } from "../src/lib/product-images";

/**
 * Builds a demo catalog from a Shopify store's public product feed, so the
 * demo shows a brand's real products, colours, sizes, prices and photos.
 * Only the catalog is real: the demo seed makes up sales, stock and suppliers.
 * The photo kept is the product lying flat with no model (see src/lib/product-images.ts);
 * when most of the store has flat photos, colourways without one are left out.
 *
 *   npx tsx scripts/catalog.ts --store www.psychobunny.com --out db/demo/psycho-bunny.json
 *   npx tsx scripts/catalog.ts --files page1.json page2.json --out db/demo/brand.json
 */

export type CatalogItem = {
  title: string;
  handle: string;
  styleCode: string | null;
  category: string;
  colour: string;
  sizes: string[];
  price: number;
  imageUrl: string | null;
  launchedAt: string;
  isNew: boolean;
};

type ShopifyProduct = {
  title: string;
  handle: string;
  product_type: string;
  tags: string[];
  created_at: string;
  options: { name: string; values: string[] }[];
  variants: { option1: string | null; option2: string | null; option3: string | null; price: string; available?: boolean }[];
  images: { src: string; alt?: string | null }[];
};

// Store product types to demo categories, with how many colourways of each to keep.
const CATEGORIES: { name: string; types: RegExp; quota: number }[] = [
  { name: "Tees", types: /T-SHIRTS|^MENS TOPS$/i, quota: 12 },
  { name: "Polos", types: /POLOS/i, quota: 10 },
  { name: "Fleece", types: /FLEECE \/ TRACK TOPS/i, quota: 8 },
  { name: "Swim", types: /SWIMWEAR/i, quota: 5 },
  { name: "Shorts", types: /SHORTS/i, quota: 5 },
  { name: "Pants", types: /PANTS/i, quota: 4 },
  { name: "Outerwear", types: /OUTERWEAR|JACKETS/i, quota: 4 },
  { name: "Shirts", types: /SHIRTS$/i, quota: 3 },
  { name: "Sweaters", types: /SWEATERS/i, quota: 3 },
];
const MAX_NEW = 8;

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^|[\s-])([a-z])/g, (_m, sep: string, c: string) => sep + c.toUpperCase());

/** A trailing style code such as " - MT0200658": six or more letters and digits, at least one a digit. */
const STYLE_CODE = /\s*-\s*((?=[A-Z0-9]*\d)[A-Z0-9]{6,})\s*$/i;

export function cleanTitle(title: string) {
  return titleCase(title.replace(/^MEN['’]?S\s+/i, "").replace(STYLE_CODE, ""));
}
export function styleCode(title: string) {
  return STYLE_CODE.exec(title)?.[1]?.toUpperCase() ?? null;
}
/** "100 WHITE" → "White"; "423 BARITONE BLUE" → "Baritone Blue". */
export function cleanColour(value: string) {
  return titleCase(value.replace(/^\d{2,4}\s+/, ""));
}
/** "5/M" → "M". */
export function cleanSize(value: string) {
  return value.replace(/^\d+\//, "").trim();
}

export function curate(products: ShopifyProduct[]): CatalogItem[] {
  const out: CatalogItem[] = [];
  let newCount = 0;
  const candidates = products
    .filter((p) => /^MEN/i.test(p.product_type) && p.images.length && p.variants.some((v) => v.available !== false))
    .filter((p) => !p.tags.includes("product_status:Markdowns"))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const photos = (p: ShopifyProduct) => p.images.map((i) => ({ url: i.src, alt: i.alt }));
  const flatShare = candidates.filter((p) => flatImage(photos(p))).length / Math.max(1, candidates.length);
  for (const cat of CATEGORIES) {
    const picked: CatalogItem[] = [];
    const perStyle = new Map<string, number>();
    for (const p of candidates.filter((x) => cat.types.test(x.product_type) && !CATEGORIES.slice(0, CATEGORIES.indexOf(cat)).some((c) => c.types.test(x.product_type)))) {
      if (picked.length >= cat.quota) break;
      if (flatShare >= 0.5 && !flatImage(photos(p))) continue;
      const code = styleCode(p.title) ?? p.handle;
      // At most two colourways of a style, so the demo has range.
      if ((perStyle.get(code) ?? 0) >= 2) continue;
      const colourIndex = p.options.findIndex((o) => /^colou?r$/i.test(o.name));
      const sizeIndex = p.options.findIndex((o) => /size/i.test(o.name));
      if (colourIndex < 0) continue;
      const key = (["option1", "option2", "option3"] as const);
      const colour = p.variants[0]?.[key[colourIndex]!];
      const sizes = sizeIndex < 0 ? ["One size"] : [...new Set(p.variants.map((v) => cleanSize(v[key[sizeIndex]!] ?? "")).filter(Boolean))];
      if (!colour || !sizes.length) continue;
      const isNew = p.tags.includes("product_status:New Arrivals") && newCount < MAX_NEW;
      if (isNew) newCount += 1;
      perStyle.set(code, (perStyle.get(code) ?? 0) + 1);
      picked.push({
        title: cleanTitle(p.title),
        handle: p.handle,
        styleCode: styleCode(p.title),
        category: cat.name,
        colour: cleanColour(colour),
        sizes,
        price: Number(p.variants[0]!.price),
        imageUrl: hubImage(photos(p), p.images[0]!.src),
        launchedAt: p.created_at,
        isNew,
      });
    }
    out.push(...picked);
  }
  return out;
}

async function fetchStore(domain: string): Promise<ShopifyProduct[]> {
  const all: ShopifyProduct[] = [];
  for (let page = 1; page <= 40; page++) {
    const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`);
    if (!res.ok) throw new Error(`${domain} answered ${res.status}`);
    const { products } = (await res.json()) as { products: ShopifyProduct[] };
    if (!products.length) break;
    all.push(...products);
  }
  return all;
}

async function main() {
  const args = process.argv.slice(2);
  const out = args.includes("--out") ? args[args.indexOf("--out") + 1]! : null;
  let products: ShopifyProduct[];
  if (args.includes("--store")) products = await fetchStore(args[args.indexOf("--store") + 1]!);
  else {
    const files = args.slice(args.indexOf("--files") + 1).filter((a) => !a.startsWith("--") && a !== out);
    products = files.flatMap((f) => (JSON.parse(readFileSync(f, "utf8")) as { products: ShopifyProduct[] }).products);
  }
  const catalog = curate(products);
  const json = JSON.stringify(catalog, null, 1);
  if (out) writeFileSync(out, json + "\n");
  else console.log(json);
  console.error(`${catalog.length} colourways from ${products.length} products: ${[...new Set(catalog.map((c) => c.category))].join(", ")}`);
}

if (/[\\/]catalog\.ts$/.test(process.argv[1] ?? "")) main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
