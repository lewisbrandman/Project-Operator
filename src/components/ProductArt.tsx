/** A product card's picture: the Shopify image when there is one, otherwise a drawing in the colour. */

const SWATCHES: Record<string, string> = {
  navy: "#1f2f57", black: "#15171c", white: "#ecebe6", "heather grey": "#9b9fa6", grey: "#8e939b", sand: "#cdb892",
  forest: "#2f4b3b", burgundy: "#6a2232", sky: "#9cc3e6", red: "#b3322f", blue: "#2f5fae", green: "#3f7a4f",
  cream: "#efe6d2", olive: "#6b6b3a", brown: "#6b4a33", pink: "#e7a9b6", orange: "#d9772b", yellow: "#e6c84f",
};

export function swatch(color: string) {
  const key = color.trim().toLowerCase();
  if (SWATCHES[key]) return SWATCHES[key]!;
  for (const [name, hex] of Object.entries(SWATCHES)) if (key.includes(name)) return hex;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 30% 40%)`;
}

function isLight(hex: string) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x!, 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! > 150;
}

const SHAPES: [RegExp, string][] = [
  [/short|trunk|pant|jean|chino|swim|jogger/i, "M27 22h46l5 58H56l-6-34-6 34H22z"],
  [/jacket|vest|coat|outer|parka|quilt/i, "M36 14l14 6 14-6 10 6 12 50-9 3-9-30v51H32V43l-9 30-9-3 12-50z M50 20v66"],
  [/hood|sweat|zip|crew|knit|sweater|fleece|cardigan/i, "M35 16l15 5 15-5 9 5 12 50-9 3-10-32v48H33V42l-10 32-9-3 12-50z M42 17q8 12 16 0"],
  [/polo/i, "M33 18l11-5 6 9 6-9 11 5 14 17-11 7-5-6v48H35V36l-5 6-11-7z M44 13l6 15 6-15"],
  [/./, "M33 18l11-5q6 8 12 0l11 5 14 17-11 7-5-6v48H35V36l-5 6-11-7z"],
];

/** Shopify's image CDN resizes on request; ask for what the card needs. */
export function sizedImage(url: string, width: number) {
  if (!/cdn\.shopify\.com|\/cdn\/shop\//.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}width=${width}`;
}

/** A small square picture of the product for tables and feeds. */
export function Thumb({ title, color, category, imageUrl }: { title: string; color: string | null; category?: string | null; imageUrl: string | null }) {
  return (
    <span className="thumb" aria-hidden>
      {imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={sizedImage(imageUrl, 120)} alt="" loading="lazy" />
      ) : (
        <svg viewBox="0 0 100 100">
          <path d={SHAPES.find(([re]) => re.test(`${title} ${category ?? ""}`))![1]} fill={swatch(color || "navy")} />
        </svg>
      )}
    </span>
  );
}

export function ProductArt({ title, category, color, imageUrl }: { title: string; category: string | null; color: string; imageUrl: string | null }) {
  if (imageUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="art" src={sizedImage(imageUrl, 600)} alt={`${title}${color ? `, ${color}` : ""}`} loading="lazy" />;
  }
  const fill = swatch(color || "navy");
  const light = isLight(fill);
  const shape = SHAPES.find(([re]) => re.test(`${title} ${category ?? ""}`))![1];
  return (
    <div className="art" style={{ background: `radial-gradient(120% 90% at 30% 20%, rgba(255,255,255,0.10), transparent 60%), #0e2444` }} aria-hidden>
      <svg viewBox="0 0 100 100" width="100%" height="100%">
        <path d={shape} fill={fill} stroke={light ? "rgba(11,31,58,0.35)" : "rgba(255,255,255,0.22)"} strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
