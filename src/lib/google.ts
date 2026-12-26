import { createHash, randomBytes } from "node:crypto";
import { env } from "./env";

/**
 * Sign in with Google (OpenID Connect, authorization code with PKCE). Google
 * tells us the person's verified email; Operator matches it to a user it
 * already has, or to its own team in OPERATOR_STAFF_EMAILS. Nothing else
 * from the Google account is kept.
 */
export const googleEnabled = () => !!(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);
export const googleRedirectUri = () => `${env().APP_URL}/api/auth/google/callback`;

const b64url = (b: Buffer) => b.toString("base64url");

export function googleStart() {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: env().GOOGLE_CLIENT_ID!,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: "openid email",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), state, verifier };
}

/** Swaps the code for the person's verified email, or null. */
export async function googleEmail(code: string, verifier: string): Promise<string | null> {
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env().GOOGLE_CLIENT_ID!,
      client_secret: env().GOOGLE_CLIENT_SECRET!,
      redirect_uri: googleRedirectUri(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!token.ok) return null;
  const { access_token } = (await token.json()) as { access_token?: string };
  if (!access_token) return null;
  const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${access_token}` } });
  if (!info.ok) return null;
  const { email, email_verified } = (await info.json()) as { email?: string; email_verified?: boolean };
  return email && email_verified ? email.trim().toLowerCase() : null;
}

export function isStaffEmail(email: string) {
  return env()
    .OPERATOR_STAFF_EMAILS.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.trim().toLowerCase());
}
