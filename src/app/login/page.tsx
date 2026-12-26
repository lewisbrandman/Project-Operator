import { redirect } from "next/navigation";
import { authenticate, createSession, getSession } from "@/lib/auth";

const ERRORS: Record<string, string> = {
  "1": "That email and password don\u2019t match.",
};

export const metadata = { title: "Sign in" };

async function signIn(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const user = await authenticate(email, password);
  if (!user) redirect("/login?error=1");
  await createSession(user.userId, user.brandId);
  redirect(user.staff ? "/brands" : "/hub");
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
