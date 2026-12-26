import Link from "next/link";
import { redirect } from "next/navigation";
import { ModuleNav } from "@/components/ModuleNav";
import { destroySession, requireSession } from "@/lib/auth";
import { brandLogo } from "@/lib/brands";

async function signOut() {
  "use server";
  await destroySession();
  redirect("/login");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const logo = await brandLogo(session.brandId);
  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-left">
          <Link href="/hub" className="wordmark" aria-label="Operator, home">
            [operator]
          </Link>
          <span className="brand-dot" aria-hidden="true" />
          <Link href="/brands" className="brand-mark" title="All brands">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo ? <img src={logo} alt={session.brandName} /> : <span>{session.brandName}</span>}
          </Link>
        </div>
        <div className="topbar-right">
          {session.isDemoBrand && <span className="demo-tag">Demo data</span>}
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
