import { Fragment } from "react";
import { CAPITAL_KINDS, type CapitalSource } from "@/lib/directory";
import { countryName } from "@/lib/countries";
import { LenderLogo } from "./LenderLogo";

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** Real lenders and investors for the brand's country, each with its logo, website and contact. */
export function Lenders({
  lenders,
  country,
}: {
  lenders: CapitalSource[];
  country: string | null;
}) {
  return (
    <div className="panel table-wrap">
      <table className="middle">
        <thead>
          <tr>
            <th>Who to call{country ? `, ${countryName(country)}` : ""}</th>
            <th>Terms we found</th>
            <th>Contact</th>
          </tr>
        </thead>
        <tbody>
          {lenders.map((l, i) => {
            const email = !!l.contact && !/^https?:/.test(l.contact);
            const kindName =
              CAPITAL_KINDS[l.kind as keyof typeof CAPITAL_KINDS] ?? l.kind;
            return (
              <Fragment key={l.slug}>
                {(i === 0 || lenders[i - 1]!.kind !== l.kind) && (
                  <tr className="group-row">
                    <td colSpan={3}>{kindName}</td>
                  </tr>
                )}
                <tr>
                  <td>
                    <div className="with-thumb">
                      <LenderLogo
                        name={l.name}
                        logo={l.logo}
                        domain={l.domain}
                      />
                      <div>
                        {l.website ? (
                          <a
                            href={l.website}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="strong-link"
                          >
                            {l.name} ↗
                          </a>
                        ) : (
                          <strong>{l.name}</strong>
                        )}
                        {l.why && (
                          <div className="muted small-text clamp-2">
                            {l.why}
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="small-text">
                    {l.terms ? (
                      <div className="clamp-2" title={l.terms}>
                        {l.terms}
                      </div>
                    ) : (
                      <span className="muted">Not published</span>
                    )}
                    {l.size && !/^not published/i.test(l.size) && <div className="muted">{l.size}</div>}
                  </td>
                  <td className="nowrap">
                    {l.contact ? (
                      <a
                        href={email ? `mailto:${l.contact}` : l.contact}
                        target={email ? undefined : "_blank"}
                        rel="noopener noreferrer"
                      >
                        {email ? l.contact : `${host(l.contact)} ↗`}
                      </a>
                    ) : l.website ? (
                      <a
                        href={l.website}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {host(l.website)} ↗
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              </Fragment>
            );
          })}
          {lenders.length === 0 && (
            <tr>
              <td colSpan={3} className="empty">
                Banks and lenders show here once each one has been checked.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
