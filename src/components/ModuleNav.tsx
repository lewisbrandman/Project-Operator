"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const MODULES = [
  { href: "/marketing", label: "Marketing" },
  { href: "/merchandising", label: "Merchandising" },
  { href: "/hub", label: "Hub" },
  { href: "/allocation", label: "Allocation" },
  { href: "/finance", label: "Finance" },
  { href: "/suppliers", label: "Suppliers" },
];

export function ModuleNav() {
  const pathname = usePathname();
  return (
    <nav className="modules" aria-label="Modules">
      {MODULES.map((m) => (
        <Link key={m.href} href={m.href} className={`module${pathname.startsWith(m.href) ? " active" : ""}`}>
          {m.label}
        </Link>
      ))}
    </nav>
  );
}
