"use client";

import { useEffect, useRef, useState } from "react";

/** A lender's logo: the one found on its own site, else its site's icon, else its first letter. */
export function LenderLogo({ name, logo, domain }: { name: string; logo: string | null; domain: string | null }) {
  const sources = [logo, domain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128` : null].filter((s): s is string => !!s);
  const [i, setI] = useState(0);
  const img = useRef<HTMLImageElement>(null);
  // An image that failed before the page came alive never fires onError, so check once on mount.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) setI((n) => n + 1);
  }, [i]);
  return (
    <span className="lender-logo" aria-hidden>
      {i < sources.length ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img ref={img} src={sources[i]} alt="" referrerPolicy="no-referrer" onError={() => setI(i + 1)} />
      ) : (
        <span>{name.slice(0, 1)}</span>
      )}
    </span>
  );
}
