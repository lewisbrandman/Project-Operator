import { TabInputs } from "@/components/TabInputs";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { LocalTime } from "@/components/LocalTime";
import { ProductArt, Thumb } from "@/components/ProductArt";
import { ProductLink } from "@/components/ProductLink";
import { productUrl, storeUrl } from "@/lib/brands";
import { requireSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { env } from "@/lib/env";
import { fmt1, fmtInt, fmtMoney, fmtCover } from "@/lib/format";
import { pct, SIGNAL_TEXT } from "@/lib/merch/engagement";
import { engagementSources, ensureRegions, loadCategories, rankForBrand, recentSales } from "@/lib/merch/load";
import { ago, railFrom } from "@/lib/merch/rank";
import { RULE_IDS, RULES, type RuleId } from "@/lib/merch/rules";
import type { Call, MerchPolicy, RankedItem } from "@/lib/merch/types";
import { clearOverride, saveRules, setOverride } from "./actions";
import { TabAssumptions } from "@/components/scenarios/ScenarioSection";

export const metadata = { title: "Merchandising" };

const PAGE_SIZE = 100;
const CALLS: Record<Call, { label: string; dot: string; tip: string }> = {
  push: { label: "Push", dot: "good", tip: "Selling fast and in stock: give it the best places and the ad budget" },
  clear: { label: "Clear", dot: "warn", tip: "Slow, with too much stock: gets every few places so it sells through" },
  hold: { label: "Hold", dot: "", tip: "Ranks on its selling, no special treatment" },
  pull: { label: "Pull", dot: "bad", tip: "Too few sizes or units online: kept off the top until stock is back" },
};
const OVERRIDE_TEXT = { pin: "Pinned", push: "Pushed", bury: "Buried", hide: "Hidden" } as const;

type Search = { region?: string; category?: string; page?: string };

export default async function MerchandisingPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireSession();
  const sp = await searchParams;
  let regionCode = sp.region || null;
  const category = sp.category || null;
  const page = Math.max(1, Number(sp.page) || 1);

  const regions0 = await ensureRegions(session.brandId);
  if (regionCode && !regions0.some((r) => r.code === regionCode)) regionCode = null;
  const [{ ranking, regions, policy }, categories, shop, sources] = await Promise.all([
    rankForBrand(session.brandId, { regionCode, category }),
    loadCategories(session.brandId),
    queryOne<{ shop_domain: string }>(`select shop_domain from shops where brand_id = $1 and uninstalled_at is null limit 1`, [session.brandId]),
    engagementSources(session.brandId),
  ]);
  const region = ranking.region;
  const [sales, store] = await Promise.all([recentSales(session.brandId, region, regions, 14), storeUrl(session.brandId)]);
  const now = ranking.generatedAt;
  const where = region?.name ?? "every region";

  const rail = railFrom(ranking, 8);
  const counts = { push: 0, clear: 0, hold: 0, pull: 0 } as Record<Call, number>;
  let units24h = 0;
  for (const r of ranking.items) {
    counts[r.call] += 1;
    units24h += r.regionalUnits24h;
  }
  const overrides = ranking.items.filter((r) => r.override).length;
  const byRule = Object.fromEntries(RULE_IDS.map((id) => [id, 0])) as Record<RuleId, number>;
  for (const r of ranking.items) for (const id of r.rules) byRule[id] += 1;
  const setByRule = ranking.items.filter((r) => r.rule && !r.override).length;
  const funnel = { impressions: 0, views: 0, adds: 0, purchases: 0 };
  for (const r of ranking.items) {
    if (!r.engagement) continue;
    funnel.impressions += r.engagement.impressions;
    funnel.views += r.engagement.views;
    funnel.adds += r.engagement.adds;
    funnel.purchases += r.engagement.purchases;
  }
  const lastSale = sales[0];

  const href = (next: Partial<Search>) => {
    const q = new URLSearchParams();
    const merged = { region: regionCode ?? undefined, category: category ?? undefined, ...next };
    for (const [k, v] of Object.entries(merged)) if (v) q.set(k, String(v));
    const s = q.toString();
    return `/merchandising${s ? `?${s}` : ""}`;
  };
  const pages = Math.max(1, Math.ceil(ranking.items.length / PAGE_SIZE));
  const rows = ranking.items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const endpoint = `${env().APP_URL}/api/storefront/rail`;

  return (
    <>
      <AutoRefresh seconds={30} />
      <div className="section-head">
        <div>
          <h1 className="display">What sells, rises</h1>
        </div>
        <span className="label live">
          <span className="pulse" /> Live · updated <LocalTime iso={now.toISOString()} />
        </span>
      </div>

      <nav className="pills" aria-label="Regions">
        <Link href={href({ region: undefined, page: undefined })} className={!region ? "on" : ""}>
          Everywhere
        </Link>
        {regions.map((r) => (
          <Link key={r.code} href={href({ region: r.code, page: undefined })} className={region?.code === r.code ? "on" : ""}>
            {r.name}
          </Link>
        ))}
      </nav>
      {categories.length > 1 && (
        <nav className="pills small" aria-label="Categories">
          <Link href={href({ category: undefined, page: undefined })} className={!category ? "on" : ""}>
            All products
          </Link>
          {categories.map((c) => (
            <Link key={c} href={href({ category: c, page: undefined })} className={category === c ? "on" : ""}>
              {c}
            </Link>
          ))}
        </nav>
      )}

      <div className="tiles" style={{ marginTop: 24 }}>
        <div className="tile">
          <div className="label">Sold {region ? `in ${region.name}` : "everywhere"}, 24 h</div>
          <div className="value">{fmtInt(units24h)}</div>
          <div className="delta">{lastSale ? `Last sale ${ago(lastSale.at, now)}, ${lastSale.where}` : "No sales in 7 days"}</div>
        </div>
        <CallTile call="push" count={counts.push} total={ranking.items.length} />
        <CallTile call="clear" count={counts.clear} total={ranking.items.length} />
        <CallTile call="pull" count={counts.pull} total={ranking.items.length} />
        <div className="tile">
          <div className="label">Placed by rules</div>
          <div className="value">{fmtInt(setByRule)}</div>
          <div className="delta">
            {fmtInt(overrides)} set by hand {region ? `in ${region.name}` : "everywhere"}; the rest rank on their selling
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">On the site now{region ? `, ${region.name}` : ""}</h2>
          </div>
          <span className="label">{category ?? "All products"}</span>
        </div>
        {rail.length === 0 ? (
          <div className="panel empty">Nothing in stock online to show yet.</div>
        ) : (
          <div className="rail">
            {rail.map((r) => (
              <article className="card" key={r.item.key}>
                <div className="card-art">
                  <ProductLink url={productUrl(store, r.item.handle)} title={r.item.title} className="card-art-link">
                    <ProductArt title={r.item.title} category={r.item.category} color={r.item.color} imageUrl={r.item.imageUrl} />
                  </ProductLink>
                  {r.badge && (
                    <span className={`badge ${r.badge.startsWith("Just sold") ? "hot" : ""}`}>
                      <span className="dot" />
                      {r.badge}
                    </span>
                  )}
                  <span className="pos">{String(r.position).padStart(2, "0")}</span>
                </div>
                <div className="card-body">
                  <h3>
                    <ProductLink url={productUrl(store, r.item.handle)}>{r.item.title}</ProductLink>
                  </h3>
                  <div className="muted card-meta">
                    {r.item.color || "One colour"}
                    {r.item.price !== null && <> · {fmtMoney(r.item.price)}</>}
                  </div>
                  <div className="card-why">{r.reason}</div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">Rules</h2>
          </div>
          <span className="label">{sources.length ? `Engagement from ${sources.map(sourceName).join(", ")}` : "No engagement data yet"}</span>
        </div>
        {funnel.views > 0 && (
          <div className="panel funnel" aria-label="Online engagement, 7 days">
            <div>
              <span className="label">Seen in collections</span>
              <strong>{fmtInt(funnel.impressions)}</strong>
            </div>
            <div>
              <span className="label">Product views</span>
              <strong>{fmtInt(funnel.views)}</strong>
              <span className="muted">{pct(funnel.impressions ? funnel.views / funnel.impressions : null)} of those seen</span>
            </div>
            <div>
              <span className="label">Added to cart</span>
              <strong>{fmtInt(funnel.adds)}</strong>
              <span className="muted">{pct(funnel.views ? funnel.adds / funnel.views : null)} of views</span>
            </div>
            <div>
              <span className="label">Bought online</span>
              <strong>{fmtInt(funnel.purchases)}</strong>
              <span className="muted">{pct(funnel.adds ? funnel.purchases / funnel.adds : null)} of adds</span>
            </div>
            <span className="label funnel-note">Online, last 7 days{region ? `, ${region.name}` : ""}</span>
          </div>
        )}
        <form action={saveRules} className="panel rules-panel">
          <ul className="rule-list">
            {RULE_IDS.map((id) => (
              <li key={id} className={policy.rules[id] ? "" : "rule-off"}>
                <label className="rule-toggle">
                  <input type="checkbox" name={`rule_${id}`} defaultChecked={policy.rules[id]} aria-label={`${RULES[id].name} on`} />
                  <span className={`dot ${RULE_DOT[RULES[id].effect]}`} />
                  <span className="rule-name">{RULES[id].name}</span>
                  <span className="rule-short">{RULES[id].short.replace("every Nth", `every ${ordinal(policy.clearEvery || 6)}`)}</span>
                </label>
                <span className="rule-count">
                  {RULES[id].engagement && !sources.length ? <span className="muted">Needs data</span> : `${fmtInt(byRule[id])} styles`}
                </span>
              </li>
            ))}
          </ul>
          <details className="rule-tune">
            <summary>Fine-tune</summary>
            <div className="rule-tune-grid">
              {RULE_IDS.filter((id) => hasSettings(id)).map((id) => (
                <div key={id} className="rule-tune-item">
                  <span className="label">{RULES[id].name}</span>
                  <RuleSettings id={id} policy={policy} />
                </div>
              ))}
              <div className="rule-tune-item">
                <span className="label">All rules</span>
                <div className="rule-settings">
                  <label className="field inline">
                    <span className="label">Sales fade by half after (h)</span>
                    <input type="number" name="halfLifeHours" defaultValue={policy.halfLifeHours} min={6} max={336} />
                  </label>
                  <label className="field inline">
                    <span className="label">Views before rates count</span>
                    <input type="number" name="minViews" defaultValue={policy.minViews} min={5} max={10000} />
                  </label>
                  <label className="field inline">
                    <span className="label">Weight of adds (%)</span>
                    <input type="number" name="engagementWeightPct" defaultValue={Math.round(policy.engagementWeight * 100)} min={0} max={100} />
                  </label>
                </div>
              </div>
            </div>
          </details>
          <div className="rules-foot">
            <label className="check">
              <input type="checkbox" name="showBadges" defaultChecked={policy.showBadges} /> Badges for shoppers, such as &ldquo;Just sold in Ontario&rdquo;
            </label>
            <button className="btn small" type="submit" disabled={session.role === "member"}>
              Save rules
            </button>
          </div>
        </form>
      </section>

      <div className="merch-row section">
          <section>
            <div className="section-head">
              <h2 className="title">Latest sales</h2>
              <span className="label">{where}</span>
            </div>
            <div className="panel feed">
              {sales.length === 0 && <div className="empty">No retail or online sales {region ? `in ${region.name} ` : ""}in 7 days.</div>}
              {sales.map((s, i) => (
                <div className="feed-row with-thumb" key={i}>
                  <ProductLink url={productUrl(store, s.handle)} title={s.title}>
                    <Thumb title={s.title} color={s.color} imageUrl={s.imageUrl} />
                  </ProductLink>
                  <div>
                    <div>
                      <ProductLink url={productUrl(store, s.handle)}>{s.title}</ProductLink>
                      <span className="muted">
                        {" "}
                        · {s.color ?? "One colour"}
                        {s.size && s.size !== "One size" ? ` · ${s.size}` : ""}
                        {s.units > 1 ? ` · ×${s.units}` : ""}
                      </span>
                    </div>
                    <div className="label">
                      <span className={`dot ${now.getTime() - s.at.getTime() < 3_600_000 ? "good" : ""}`} />
                      {s.where} · {ago(s.at, now)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        <div className="merch-side">

          <section className="section">
            <div className="panel install">
              <span className="title">On your Shopify site</span>
              <p className="muted">
                Add the <strong>Operator rail</strong> block to the home page and to collection pages in the theme editor. Each
                shopper gets their region&apos;s order, worked out from where they browse from; nothing about them is stored.
              </p>
              <code>
                {endpoint}?shop={shop?.shop_domain ?? "your-store.myshopify.com"}
                {region ? `&region=${region.code}` : ""}
              </code>
              <p className="muted">
                The <strong>Operator pixel</strong> counts collection views, product views, adds to cart and purchases for each
                style, by region, for shoppers who allow analytics. It turns on when you connect Shopify.
              </p>
              {!shop && <p className="label">Connect Shopify in Settings to switch them on.</p>}
            </div>
          </section>
        </div>
      </div>

      <div className="section">
        <section>
          <div className="section-head">
            <h2 className="title">Ranking</h2>
            <span className="label">
              {fmtInt(ranking.items.length)} styles and colours · changes apply {region ? `in ${region.name} only` : "everywhere"}
            </span>
          </div>
          <div className="panel table-wrap">
            <table className="ranking">
              <thead>
                <tr>
                  <th className="right">#</th>
                  <th>Style</th>
                  <th>Call</th>
                  <th className="right" title={`Units sold ${region ? `in ${region.name}` : "everywhere"}, last 24 hours and 7 days`}>
                    Sold 24 h · 7 d
                  </th>
                  <th className="right" title="Product views in 7 days; the share added to cart and bought">
                    Online 7 d
                  </th>
                  <th className="right">Sizes online</th>
                  <th className="right">Cover</th>
                  <th>Why, and your call</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Row key={r.item.key} r={r} regionCode={region?.code ?? null} regional={!!region} minViews={policy.minViews} store={store} />
                ))}
              </tbody>
            </table>
            {pages > 1 && (
              <div className="pager">
                <span>
                  Page {page} of {pages}
                </span>
                <span className="actions">
                  {page > 1 && (
                    <Link className="btn ghost small" href={href({ page: String(page - 1) })}>
                      Previous
                    </Link>
                  )}
                  {page < pages && (
                    <Link className="btn ghost small" href={href({ page: String(page + 1) })}>
                      Next
                    </Link>
                  )}
                </span>
              </div>
            )}
          </div>
        </section>

      </div>
      <TabInputs tab="merchandising" />
      <TabAssumptions tab="merchandising" />
    </>
  );
}

function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

const RULE_DOT = { pull: "bad", top: "good", bury: "bad", push: "good", clear: "warn", email: "warn" } as const;
const RULE_TAG = { pull: "bad", top: "good", bury: "bad", push: "good", clear: "warn", email: "warn" } as const;

function sourceName(source: string) {
  return source === "pixel" ? "the Operator pixel" : source === "ga4" ? "Google Analytics" : "an import";
}

/** The settings each rule has, inline in its row. */
const hasSettings = (id: RuleId) => ["stock_guard", "just_sold", "selling", "clearing"].includes(id);

function RuleSettings({ id, policy }: { id: RuleId; policy: MerchPolicy }) {
  const n = (name: string, value: number, min: number, max: number, label: string) => (
    <label className="field inline">
      <span className="label">{label}</span>
      <input type="number" name={name} defaultValue={value} min={min} max={max} />
    </label>
  );
  switch (id) {
    case "stock_guard":
      return (
        <div className="rule-settings">
          {n("minSizeSharePct", Math.round(policy.minSizeShare * 100), 0, 100, "Min sizes %")}
          {n("minUnits", policy.minUnits, 0, 1000, "Min units")}
          {n("promiseCoverWeeks", policy.promiseCoverWeeks, 0, 26, "Min weeks of cover")}
        </div>
      );
    case "just_sold":
      return (
        <div className="rule-settings">
          {n("justSoldSlots", policy.justSoldSlots, 0, 12, "Top places")}
          {n("justSoldHours", policy.justSoldHours, 1, 168, "For hours")}
        </div>
      );
    case "front_door":
      return <span className="muted small-text">Scores from Marketing, Outreach; regions under 40% returning customers</span>;
    case "selling":
      return <div className="rule-settings">{n("pushSharePct", Math.round(policy.pushShare * 100), 0, 100, "Hottest %")}</div>;
    case "clearing":
      return (
        <div className="rule-settings">
          {n("clearCoverWeeks", policy.clearCoverWeeks, 1, 104, "Cover over (wk)")}
          {n("clearEvery", policy.clearEvery, 0, 50, "Every Nth place")}
        </div>
      );
    default:
      return <span className="muted small-text">Compared with the other styles here</span>;
  }
}

function CallTile({ call, count, total }: { call: Call; count: number; total: number }) {
  const c = CALLS[call];
  return (
    <div className="tile" title={c.tip}>
      <div className="label">
        <span className={`dot ${c.dot}`} />
        {c.label}
      </div>
      <div className="value">{fmtInt(count)}</div>
      <div className="delta">{total ? `${Math.round((count / total) * 100)}% of styles · ${c.tip.split(":")[0]}` : c.tip}</div>
    </div>
  );
}

function Row({ r, regionCode, regional, minViews, store }: { r: RankedItem; regionCode: string | null; regional: boolean; minViews: number; store: string | null }) {
  const e = r.engagement;
  const c = CALLS[r.call];
  const o = r.override;
  const scopeLabel = o ? (o.regionCode ? "here" : "everywhere") : "";
  return (
    <tr className={r.block === "hidden" ? "row-hidden" : ""}>
      <td className="right muted">{r.position || "—"}</td>
      <td className="style-cell">
        <div className="with-thumb top">
          <ProductLink url={productUrl(store, r.item.handle)} title={r.item.title}>
            <Thumb title={r.item.title} color={r.item.color} category={r.item.category} imageUrl={r.item.imageUrl} />
          </ProductLink>
          <div>
            <div>
              <ProductLink url={productUrl(store, r.item.handle)}>{r.item.title}</ProductLink>
            </div>
            <div className="muted small-text">
              {r.item.color || "One colour"}
              {r.item.category ? ` · ${r.item.category}` : ""}
            </div>
          </div>
        </div>
      </td>
      <td title={c.tip} className="call-cell">
        <span className={`dot ${c.dot}`} />
        {c.label}
        {o ? (
          <span className="tag">
            {OVERRIDE_TEXT[o.action]} {scopeLabel}
          </span>
        ) : (
          r.rules.map((id) => (
            <span key={id} className={`tag ${RULE_TAG[RULES[id].effect]}`} title={RULES[id].then}>
              {RULES[id].name}
            </span>
          ))
        )}
        {r.signals
          .filter((sig) => !r.rules.includes(sig as RuleId))
          .map((sig) => (
            <span key={sig} className="tag quiet" title={SIGNAL_TEXT[sig].tip}>
              {SIGNAL_TEXT[sig].label}
            </span>
          ))}
      </td>
      <td className="right">
        {fmtInt(r.regionalUnits24h)} · {fmtInt(r.regionalUnits7d)}
        {regional && <div className="muted small-text">{fmtInt(r.nationalUnits7d)} everywhere</div>}
      </td>
      <td className="right online">
        {e ? (
          <>
            {fmtInt(e.views)} views
            <div className="muted small-text">
              {e.views >= minViews ? `${pct(e.addRate)} add · ${pct(e.buyRate)} buy` : "Too few to judge"}
            </div>
          </>
        ) : (
          <span className="muted">–</span>
        )}
      </td>
      <td className={`right ${r.call === "pull" ? "bad-text" : ""}`}>
        {r.item.sizesOnline}/{r.item.sizesTotal}
        <div className="muted small-text">{fmtInt(r.item.unitsOnline)} units</div>
      </td>
      <td className="right nowrap">{r.coverWeeks === null ? <span className="muted">No sales</span> : fmtCover(r.coverWeeks)}</td>
      <td>
        <div className="reason">{r.reason}</div>
        {r.flags.map((f) => (
          <div key={f} className="tag warn">
            {f}
          </div>
        ))}
        <div className="row-actions">
          {o && (o.regionCode === regionCode || !regional) ? (
            <form action={clearOverride}>
              <input type="hidden" name="overrideId" value={o.id} />
              <button className="btn ghost small" type="submit">
                Undo {OVERRIDE_TEXT[o.action].toLowerCase()}
              </button>
            </form>
          ) : (
            (["pin", "push", "bury", "hide"] as const).map((action) => (
              <form action={setOverride} key={action}>
                <input type="hidden" name="productId" value={r.item.productId} />
                <input type="hidden" name="color" value={r.item.color} />
                <input type="hidden" name="regionCode" value={regionCode ?? ""} />
                <input type="hidden" name="action" value={action} />
                <button
                  className="btn ghost small"
                  type="submit"
                  title={`${action[0]!.toUpperCase()}${action.slice(1)} ${regional ? "in this region" : "everywhere"}`}
                >
                  {action[0]!.toUpperCase() + action.slice(1)}
                </button>
              </form>
            ))
          )}
        </div>
      </td>
    </tr>
  );
}
