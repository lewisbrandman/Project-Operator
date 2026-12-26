import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, logoDataUrl } from "../src/lib/brands";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("brand logo", () => {
  it("keeps an SVG as a data URL", () => {
    const r = logoDataUrl("image/svg+xml", bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
    expect("url" in r && r.url.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });
  it("turns away other types, empty files, files too big and SVGs that aren't", () => {
    expect(logoDataUrl("image/gif", bytes("GIF89a"))).toEqual({ error: "type" });
    expect(logoDataUrl("image/png", new Uint8Array())).toEqual({ error: "empty" });
    expect(logoDataUrl("image/png", new Uint8Array(LOGO_MAX_BYTES + 1))).toEqual({ error: "size" });
    expect(logoDataUrl("image/svg+xml", bytes("<html></html>"))).toEqual({ error: "type" });
  });
});
