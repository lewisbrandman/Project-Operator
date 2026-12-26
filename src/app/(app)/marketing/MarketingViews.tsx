import Link from "next/link";

const VIEWS = [
  { id: "base", href: "/marketing", label: "Customer Base" },
  { id: "follow_up", href: "/marketing/follow-up", label: "Follow-Up Email" },
  { id: "outreach", href: "/marketing/outreach", label: "Outreach" },
  { id: "shoppers", href: "/marketing/shoppers", label: "Shoppers on the Site" },
] as const;

/**
 * Marketing's views: the audit of the customer base, outreach to customers
 * the brand knows, and the site for shoppers it doesn't.
 */
export function MarketingViews({ on }: { on: (typeof VIEWS)[number]["id"] }) {
  return (
    <div className="segmented" role="tablist" aria-label="Marketing view">
      {VIEWS.map((v) => (
        <Link key={v.id} href={v.href} className={on === v.id ? "on" : ""}>
          {v.label}
        </Link>
      ))}
    </div>
  );
}
