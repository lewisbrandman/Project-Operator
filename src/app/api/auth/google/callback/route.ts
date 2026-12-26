import { NextResponse, type NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { createSession, signInWithEmail } from "@/lib/auth";
import { env } from "@/lib/env";
import { googleEmail, googleEnabled } from "@/lib/google";

const COOKIE = "operator_google";

export async function GET(req: NextRequest) {
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, env().APP_URL));
    res.cookies.delete({ name: COOKIE, path: "/api/auth/google" });
    return res;
  };
  if (!googleEnabled()) return to("/login?error=google_off");
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const [expected, verifier] = (req.cookies.get(COOKIE)?.value ?? "").split(".");
  if (!code || !state || !expected || !verifier || state !== expected) return to("/login?error=google_failed");
  const email = await googleEmail(code, verifier);
  if (!email) return to("/login?error=google_failed");
  const user = await signInWithEmail(email);
  if (!user) return to("/login?error=google_no_account");
  await createSession(user.userId, user.brandId);
  await audit({ brandId: user.brandId, actor: user.userId, action: "session.google_sign_in" });
  return to(user.staff ? "/brands" : "/hub");
}
