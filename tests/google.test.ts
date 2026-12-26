import { afterEach, describe, expect, it } from "vitest";
import { resetEnvCache } from "../src/lib/env";
import { googleEnabled, googleStart, isStaffEmail } from "../src/lib/google";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  resetEnvCache();
});

describe("sign in with Google", () => {
  it("is off until both client settings are there", () => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    resetEnvCache();
    expect(googleEnabled()).toBe(false);
  });

  it("asks Google for the email only, with a state and a PKCE challenge", () => {
    process.env.GOOGLE_CLIENT_ID = "client-123";
    process.env.GOOGLE_CLIENT_SECRET = "test-secret";
    process.env.APP_URL = "https://operator.example";
    resetEnvCache();
    const { url, state, verifier } = googleStart();
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("openid email");
    expect(u.searchParams.get("redirect_uri")).toBe("https://operator.example/api/auth/google/callback");
    expect(u.searchParams.get("state")).toBe(state);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("code_challenge")).not.toBe(verifier);
  });

  it("knows Operator's own team by email, case aside", () => {
    process.env.OPERATOR_STAFF_EMAILS = "Team@Operator.example, other@operator.example";
    resetEnvCache();
    expect(isStaffEmail("team@operator.example")).toBe(true);
    expect(isStaffEmail("someone@brand.example")).toBe(false);
  });
});
