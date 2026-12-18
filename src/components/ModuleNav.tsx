"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const MODULES = [
  { href: "/trading", label: "Trading" },
  { href: "/allocation", label: "Allocation" },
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
      <span className="module soon" title="Push-and-pull merchandising and marketing is the next module">
        Merchandising<sup>Next</sup>
      </span>
    </nav>
  );
}
