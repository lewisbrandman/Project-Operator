import { describe, expect, it } from "vitest";
import { domainOf, loadDirectory, parseCapital, parseSupplier, safeContact } from "../src/lib/directory";
import { suits } from "../src/lib/tags";

const RESEARCH = {
  name: "Cotton Knit S.A.C.",
  country: "pe",
  city: "Lima",
  website: "https://www.cottonknit.com/en",
  kind: "factory",
  for: ["men", "women"],
  makes: ["apparel", "knitwear", "nonsense"],
  specialties: "Pima cotton knits",
  certifications: ["WRAP"],
  min_order: null,
  contact: null,
  email: "Sales@CottonKnit.com",
  contact_page: "https://www.cottonknit.com/en/contact",
  phone: "+51 1 000 0000",
  source: "https://www.cottonknit.com/en",
  verified: true,
  checked_on: "2026-12-26",
  domain: "cottonknit.com",
  customers: ["Brand A", "Brand B"],
  scale: "About 1,500 people",
  why: "Fine Pima knits for polos.",
};

describe("supplier and capital directory", () => {
  it("reads a research entry: tags it knows, a public contact, its domain and why", () => {
    const e = parseSupplier(RESEARCH)!;
    expect(e).toMatchObject({
      name: "Cotton Knit S.A.C.",
      country: "PE",
      slug: "cotton-knit-s-a-c-pe",
      forTags: ["men", "women"],
      makesTags: ["apparel", "knitwear"],
      contact: "sales@cottonknit.com",
      domain: "cottonknit.com",
      customers: ["Brand A", "Brand B"],
      why: "Fine Pima knits for polos.",
      verified: true,
      checkedOn: "2026-12-26",
    });
    expect(JSON.stringify(e)).not.toContain("000 0000");
    expect(parseSupplier({ ...RESEARCH, verified: "yes" })!.verified).toBe(false);
    expect(parseSupplier({ name: "" })).toBeNull();
  });

  it("keeps only safe links and https logos", () => {
    expect(safeContact("javascript:alert(1)")).toBeNull();
    expect(safeContact("mailto:Hello@Bank.com")).toBe("hello@bank.com");
    expect(domainOf("https://www.td.com/ca/en")).toBe("td.com");
    expect(domainOf("not a domain")).toBeNull();
    const c = parseCapital({ name: "TD Commercial Banking", kind: "bank_corporate", regions: ["ca", "XX1"], website: "https://www.td.com/ca/en/commercial-banking", logo: "http://td.com/logo.png", verified: true })!;
    expect(c).toMatchObject({ regions: ["CA"], domain: "td.com", logo: null });
    expect(parseCapital({ name: "Someone", kind: "loan_shark" })).toBeNull();
  });

  it("shows an entry only where its tags meet the brand's", () => {
    const knits = { forTags: ["men", "women"], makesTags: ["knitwear"] };
    expect(suits(knits, ["men", "apparel", "knitwear"])).toBe(true);
    expect(suits(knits, ["kids", "knitwear"])).toBe(false);
    expect(suits({ forTags: [], makesTags: ["headwear"] }, ["men", "apparel"])).toBe(false);
    expect(suits({ forTags: [], makesTags: [] }, ["women", "denim"])).toBe(true);
  });

  it("takes an entry that left the file out of the directory", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const db = { query: async (sql: string, params: unknown[] = []) => (calls.push({ sql, params }), { rows: [], rowCount: 0 }) };
    const r = await loadDirectory(db as never, [RESEARCH, { name: "" }], []);
    expect(r).toEqual({ suppliers: 1, capital: 0 });
    const unverify = calls.find((c) => /set verified = false/.test(c.sql))!;
    expect(unverify.params).toEqual([["cotton-knit-s-a-c-pe"]]);
    expect(calls.some((c) => /capital_sources/.test(c.sql))).toBe(false);
  });
});

describe("supplier kinds", () => {
  it("takes brands and distributors, and calls anything else a factory", () => {
    expect(parseSupplier({ ...RESEARCH, kind: "brand" })!.kind).toBe("brand");
    expect(parseSupplier({ ...RESEARCH, kind: "distributor" })!.kind).toBe("distributor");
    expect(parseSupplier({ ...RESEARCH, kind: "spaceship" })!.kind).toBe("factory");
  });
});
