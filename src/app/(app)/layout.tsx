import Link from "next/link";
import { redirect } from "next/navigation";
import { ModuleNav } from "@/components/ModuleNav";
import { destroySession, requireSession } from "@/lib/auth";

async function signOut() {
  "use server";
  await destroySession();
  redirect("/login");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/trading" className="wordmark" aria-label="Operator, home">
          [operator]
        </Link>
        <div className="topbar-right">
          {session.isDemoBrand && <span className="demo-tag">Demo data</span>}
          <span>{session.brandName}</span>
          <Link href="/settings">Settings</Link>
          <form action={signOut}>
            <button className="btn ghost small" type="submit">
              Sign out
            </button>
          </form>
        </div>
      </header>
      <ModuleNav />
      <main>{children}</main>
    </div>
  );
}
