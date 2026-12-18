import Link from "next/link";

/** The two halves of marketing: customers who have ordered, and anonymous shoppers on the site. */
export function MarketingViews({ on }: { on: "customers" | "shoppers" }) {
  return (
    <div className="segmented" role="tablist" aria-label="Marketing view">
      <Link href="/marketing" className={on === "customers" ? "on" : ""}>
        Customers
      </Link>
      <Link href="/marketing/shoppers" className={on === "shoppers" ? "on" : ""}>
        Shoppers on the site
      </Link>
    </div>
  );
}
