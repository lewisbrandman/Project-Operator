import { redirect } from "next/navigation";
import { authenticate, createSession, getSession } from "@/lib/auth";
import { googleEnabled } from "@/lib/google";

const ERRORS: Record<string, string> = {
  "1": "That email and password don\u2019t match.",
  google_no_account: "There\u2019s no Operator account for that Google address yet.",
  google_failed: "Google sign-in didn\u2019t go through. Try again.",
  google_off: "Google sign-in isn\u2019t set up yet.",
};

export const metadata = { title: "Sign in" };

async function signIn(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const user = await authenticate(email, password);
  if (!user) redirect("/login?error=1");
  await createSession(user.userId, user.brandId);
  redirect("/hub");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getSession()) redirect("/hub");
  const { error } = await searchParams;
  return (
    <main className="login">
      <form action={signIn} className="login-card">
        <div>
          <div className="wordmark">[operator]</div>
          <h1 className="display" style={{ marginTop: 18 }}>
            Run the business
            <br />
            from one place.
          </h1>
        </div>
        {error && <div className="notice bad">{ERRORS[error] ?? ERRORS["1"]}</div>}
        {googleEnabled() && (
          <>
            <a className="btn ghost google-btn" href="/api/auth/google">
              <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
                <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
              </svg>
              Continue with Google
            </a>
            <div className="login-or">
              <span>or</span>
            </div>
          </>
        )}
        <label className="field">
          <span className="label">Email</span>
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label className="field">
          <span className="label">Password</span>
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <button className="btn" type="submit">
          Sign in
        </button>
      </form>
    </main>
  );
}
