import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { googleEnabled, googleStart } from "@/lib/google";

const COOKIE = "operator_google";

export async function GET() {
  if (!googleEnabled()) return NextResponse.redirect(new URL("/login?error=google_off", env().APP_URL));
  const { url, state, verifier } = googleStart();
  const res = NextResponse.redirect(url);
  res.cookies.set(COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth/google",
    maxAge: 600,
  });
  return res;
}
