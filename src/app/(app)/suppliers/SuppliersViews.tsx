import Link from "next/link";

const VIEWS = [
  { id: "yours", href: "/suppliers", label: "Your Suppliers" },
  { id: "directory", href: "/suppliers/directory", label: "Directory" },
] as const;

/** Suppliers' views: the brand's own suppliers, and the shared directory of real ones that suit it. */
export function SuppliersViews({ on }: { on: (typeof VIEWS)[number]["id"] }) {
  return (
    <div className="segmented" role="tablist" aria-label="Suppliers view">
      {VIEWS.map((v) => (
        <Link key={v.id} href={v.href} className={on === v.id ? "on" : ""}>
          {v.label}
        </Link>
      ))}
    </div>
  );
}
