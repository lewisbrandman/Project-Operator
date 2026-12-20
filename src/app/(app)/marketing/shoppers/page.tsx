import { Thumb } from "@/components/ProductArt";
import { requireSession } from "@/lib/auth";
import { fmt1, fmtInt, fmtPct } from "@/lib/format";
import { HOLDOUT_PCT, KEEP_DAYS, sitePatterns } from "@/lib/marketing/visits";
import { MarketingViews } from "../MarketingViews";

export const metadata = { title: "Shoppers on the site" };

const pct1 = (v: number) => `${(v * 100).toFixed(1)}%`;
const times = (v: number) => `×${v >= 10 ? v.toFixed(1) : v.toFixed(2)}`;
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SOURCE = { search: "Search engines", social: "Social", email: "Email", direct: "Typed in or bookmarked", other: "Other sites" } as Record<string, string>;
const landingName = (l: string) =>
  l === "home" ? "Home page" : l === "product" ? "A product page" : l === "search" ? "Site search" : l.startsWith("collection:") ? `Collection: ${l.slice(11).replace(/-/g, " ")}` : "Other pages";

export default async function ShoppersPage() {
  const session = await requireSession();
  const p = await sitePatterns(session.brandId);

  const header = (
    <div className="section-head">
      <div>
        <h1 className="display">Shoppers on the site</h1>
        <p className="subtitle">
          Anonymous visits, from the Operator pixel, for shoppers who allow analytics: what they look at first, what they go on to buy, and
          whether ordering the site for each shopper sells more. A shopper is a hashed browser id, never a name or email, and visits are
          deleted after {KEEP_DAYS} days.
        </p>
      </div>
      <MarketingViews on="shoppers" />
    </div>
  );

  if (!p.total.visits) {
    return (
      <>
        {header}
        <div className="panel empty">No visits yet. They appear once the Operator pixel is on and shoppers who allow analytics browse the store.</div>
      </>
    );
  }

  const ruledRate = p.ruled.visits ? p.ruled.purchases / p.ruled.visits : 0;
  const holdRate = p.holdout.visits ? p.holdout.purchases / p.holdout.visits : 0;
  const lift = holdRate ? ruledRate / holdRate - 1 : null;
  const clear = p.pValue !== null && p.pValue < 0.05;
  const newRate = p.returning.new.visits ? p.returning.new.purchases / p.returning.new.visits : 0;
  const backRate = p.returning.back.visits ? p.returning.back.purchases / p.returning.back.visits : 0;
  const judged = p.firstLooks.filter((f) => f.visits >= 30);
  const top = judged.slice(0, 6);
  const bottom = judged.length > 10 ? judged.slice(-4) : [];

  return (
    <>
      {header}

      <div className="tiles three">
        <div className="tile">
          <div className="label">Visits, last {p.days} days</div>
          <div className="value">{fmtInt(p.total.visits)}</div>
          <div className="delta">{pct1(p.rate)} bought something in the visit</div>
        </div>
        <div className="tile">
          <div className="label">Return visits</div>
          <div className="value">{fmtPct(p.returning.back.visits / p.total.visits)}</div>
          <div className="delta">
            They buy in {pct1(backRate)} of visits; first visits in {pct1(newRate)}
          </div>
        </div>
        <div className="tile">
          <div className="label">
            <span className={`dot ${lift === null ? "" : clear && lift > 0 ? "good" : clear && lift < 0 ? "bad" : "warn"}`} />
            Ordered for each shopper
          </div>
          <div className="value">{lift === null ? "—" : `${lift >= 0 ? "+" : ""}${Math.round(lift * 100)}%`}</div>
          <div className="delta">
            Buying rate against the {HOLDOUT_PCT}% shown the region&apos;s order ·{" "}
            {p.pValue === null ? "too early to tell" : clear ? "a clear difference" : "not yet a clear difference"}
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Is ordering the site for each shopper working?</h2>
          <span className="label">One shopper in ten is held back on the region&apos;s order, chosen at random and kept there</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Shoppers who saw</th>
                <th className="right">Visits</th>
                <th className="right">Bought in the visit</th>
                <th className="right">Sales per visit</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Their own order: what goes with what they viewed, then their favourite categories</td>
                <td className="right">{fmtInt(p.ruled.visits)}</td>
                <td className="right">{pct1(ruledRate)}</td>
                <td className="right">{p.ruled.visits ? cents.format(p.ruled.revenue / p.ruled.visits) : "—"}</td>
              </tr>
              <tr>
                <td>The region&apos;s order, held back</td>
                <td className="right">{fmtInt(p.holdout.visits)}</td>
                <td className="right">{pct1(holdRate)}</td>
                <td className="right">{p.holdout.visits ? cents.format(p.holdout.revenue / p.holdout.visits) : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="small-text muted" style={{ marginTop: 10, maxWidth: "90ch" }}>
          {p.pValue === null
            ? "Too few visits in one group to compare yet."
            : `A gap this size would turn up by chance ${p.pValue < 0.001 ? "less than 1 time in 1,000" : `about ${Math.max(1, Math.round(p.pValue * 100))} times in 100`} if ordering made no difference.`}{" "}
          The buying rate is the early read; the fuller test is whether the shoppers each group brings in come back.
        </p>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">First looks that lead to a purchase</h2>
          <span className="label">
            The first style a visit viewed · median of {p.medianStylesBeforeBuying === null ? "—" : fmt1(p.medianStylesBeforeBuying)} styles viewed before buying
          </span>
        </div>
        <div className="panel table-wrap">
          <table className="middle">
            <thead>
              <tr>
                <th>First style viewed</th>
                <th className="right">Visits</th>
                <th className="right">Bought in the visit</th>
                <th className="right" title="Against all visits, pulled toward ×1.00 by 200 average visits so a small sample can't lead">
                  Against average
                </th>
              </tr>
            </thead>
            <tbody>
              {top.map((f) => (
                <FirstLook key={f.productId} f={f} />
              ))}
              {bottom.length ? (
                <tr className="gap-row">
                  <td colSpan={4}>
                    {judged.length - top.length - bottom.length} more · the weakest first looks
                  </td>
                </tr>
              ) : null}
              {bottom.map((f) => (
                <FirstLook key={f.productId} f={f} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Viewed this, then bought that</h2>
          <span className="label">Used to order the site for shoppers who viewed the first style</span>
        </div>
        <div className="panel table-wrap">
          {p.pairs.length ? (
            <table className="middle">
              <thead>
                <tr>
                  <th>Viewed</th>
                  <th>Then bought</th>
                  <th className="right">Visits</th>
                  <th className="right" title="How much more often viewers of the first style bought the second than shoppers did on average">
                    More likely
                  </th>
                </tr>
              </thead>
              <tbody>
                {p.pairs.map((x) => (
                  <tr key={`${x.viewed}|${x.bought}`}>
                    <td className="style-cell">
                      {x.viewedProduct ? (
                        <div className="with-thumb">
                          <Thumb title={x.viewedProduct.title} color={x.viewedProduct.color} category={x.viewedProduct.category} imageUrl={x.viewedProduct.image_url} />
                          <div>{x.viewedProduct.title}</div>
                        </div>
                      ) : null}
                    </td>
                    <td className="style-cell">
                      {x.boughtProduct ? (
                        <div className="with-thumb">
                          <Thumb title={x.boughtProduct.title} color={x.boughtProduct.color} category={x.boughtProduct.category} imageUrl={x.boughtProduct.image_url} />
                          <div>{x.boughtProduct.title}</div>
                        </div>
                      ) : null}
                    </td>
                    <td className="right">{fmtInt(x.together)}</td>
                    <td className="right">{times(x.lift)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="empty">No pairs yet: a pair needs at least 10 visits that viewed one style and bought the other.</div>
          )}
        </div>
      </section>

      <div className="two-col">
        <section className="section">
          <div className="section-head">
            <h2 className="title">Where visits start</h2>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>First page</th>
                  <th className="right">Visits</th>
                  <th className="right">Bought in the visit</th>
                </tr>
              </thead>
              <tbody>
                {p.landings.map((l) => (
                  <tr key={l.landing}>
                    <td>{landingName(l.landing)}</td>
                    <td className="right">{fmtInt(l.visits)}</td>
                    <td className="right">{pct1(l.visits ? l.purchases / l.visits : 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="section">
          <div className="section-head">
            <h2 className="title">What sent them</h2>
          </div>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th className="right">Visits</th>
                  <th className="right">Bought in the visit</th>
                </tr>
              </thead>
              <tbody>
                {p.sources.map((s) => (
                  <tr key={s.source}>
                    <td>{SOURCE[s.source] ?? s.source}</td>
                    <td className="right">{fmtInt(s.visits)}</td>
                    <td className="right">{pct1(s.visits ? s.purchases / s.visits : 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

function FirstLook({ f }: { f: { productId: string; title: string; color: string | null; category: string | null; imageUrl: string | null; visits: number; purchases: number; lift: number } }) {
  return (
    <tr>
      <td className="style-cell">
        <div className="with-thumb">
          <Thumb title={f.title} color={f.color} category={f.category} imageUrl={f.imageUrl} />
          <div>{f.title}</div>
        </div>
      </td>
      <td className="right">{fmtInt(f.visits)}</td>
      <td className="right">{pct1(f.visits ? f.purchases / f.visits : 0)}</td>
      <td className={`right${f.lift >= 1.15 ? " good-text" : f.lift <= 0.85 ? " bad-text" : ""}`}>{times(f.lift)}</td>
    </tr>
  );
}
