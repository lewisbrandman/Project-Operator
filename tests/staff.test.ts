import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "../src/lib/env";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  resetEnvCache();
});

describe("Operator's own team", () => {
  it("is known by email, case and spaces aside", async () => {
    const { isStaffEmail } = await import("../src/lib/auth");
    process.env.OPERATOR_STAFF_EMAILS = "Team@Operator.example, other@operator.example";
    resetEnvCache();
    expect(isStaffEmail(" team@operator.example ")).toBe(true);
    expect(isStaffEmail("someone@brand.example")).toBe(false);
    process.env.OPERATOR_STAFF_EMAILS = "";
    resetEnvCache();
    expect(isStaffEmail("team@operator.example")).toBe(false);
  });
});
