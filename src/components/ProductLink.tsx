import type { ReactNode } from "react";

/** Opens the product's own page on the brand's shop in a new tab; plain content when there is no page. */
export function ProductLink({ url, title, className, children }: { url: string | null; title?: string; className?: string; children: ReactNode }) {
  if (!url) return className ? <span className={className}>{children}</span> : <>{children}</>;
  return (
    <a className={`product-link${className ? ` ${className}` : ""}`} href={url} target="_blank" rel="noopener noreferrer" title={title ? `${title} on the shop` : undefined}>
      {children}
    </a>
  );
}
