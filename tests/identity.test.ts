import { describe, expect, it } from "vitest";
import { groupPeople, identityKey, normalizeEmail, normalizePhone } from "@/lib/marketing/identity";
import { mapOrder } from "@/lib/shopify/mappers";

describe("one customer per person", () => {
  it("reads emails and phones the same however they were typed", () => {
    expect(normalizeEmail("  Sheila.Cohen@Example.COM ")).toBe("sheila.cohen@example.com");
    expect(normalizeEmail("not an email")).toBeNull();
    expect(normalizePhone("(416) 555-0199")).toBe("+14165550199");
    expect(normalizePhone("1 416 555 0199")).toBe("+14165550199");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("555")).toBeNull();
  });

  it("keys an address with the brand's salt, so the same address matches only within a brand", () => {
    const a = identityKey("salt-a", "email", "Sheila.Cohen@example.com");
    expect(a).toBe(identityKey("salt-a", "email", "sheila.cohen@EXAMPLE.com "));
    expect(a).not.toBe(identityKey("salt-b", "email", "sheila.cohen@example.com"));
    expect(a).not.toContain("sheila");
    expect(identityKey("salt-a", "phone", "")).toBeNull();
  });

  it("joins records that share an email or a phone, directly or through another record", () => {
    const person = groupPeople([
      // The online account, a till record under a misspelled name with the same email, and a guest checkout.
      { ref: "gid://shopify/Customer/2", source: "shopify", emailKey: "e1", phoneKey: "p1" },
      { ref: "gid://shopify/Customer/9", source: "shopify", emailKey: "e1", phoneKey: null },
      { ref: "email:e1", source: "guest", emailKey: "e1", phoneKey: null },
      // A record with a mistyped email but the same phone as the account.
      { ref: "gid://shopify/Customer/5", source: "shopify", emailKey: "e-typo", phoneKey: "p1" },
      // Someone else entirely, and a record with nothing to match on.
      { ref: "gid://shopify/Customer/3", source: "shopify", emailKey: "e2", phoneKey: null },
      { ref: "gid://shopify/Customer/4", source: "shopify", emailKey: null, phoneKey: null },
    ]);
    const one = person.get("gid://shopify/Customer/2");
    expect(one).toBe("gid://shopify/Customer/2");
    for (const ref of ["gid://shopify/Customer/9", "email:e1", "gid://shopify/Customer/5"]) expect(person.get(ref)).toBe(one);
    expect(person.get("gid://shopify/Customer/3")).toBe("gid://shopify/Customer/3");
    expect(person.get("gid://shopify/Customer/4")).toBe("gid://shopify/Customer/4");
  });

  it("names a person by a shop record rather than a guest checkout", () => {
    const person = groupPeople([
      { ref: "email:aaa", source: "guest", emailKey: "aaa", phoneKey: null },
      { ref: "gid://shopify/Customer/77", source: "shopify", emailKey: "aaa", phoneKey: null },
    ]);
    expect(person.get("email:aaa")).toBe("gid://shopify/Customer/77");
  });

  it("carries an order's email and phone only when they were asked for, and never for wholesale", () => {
    const base = { id: "gid://shopify/Order/1", createdAt: "2026-01-01T00:00:00Z", sourceName: "web" };
    expect(mapOrder(base).contact).toBeUndefined();
    const withContact = mapOrder({
      ...base,
      email: "checkout@example.com",
      customer: { id: "gid://shopify/Customer/1", defaultEmailAddress: { emailAddress: "account@example.com" }, defaultPhoneNumber: null },
    });
    expect(withContact.contact).toEqual({ email: "account@example.com", phone: null });
    expect(mapOrder({ ...base, email: "buyer@shop.example", purchasingEntity: { __typename: "PurchasingCompany" } }).contact).toBeUndefined();
  });
});
