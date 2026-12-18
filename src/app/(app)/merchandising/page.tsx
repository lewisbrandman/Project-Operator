import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { LocalTime } from "@/components/LocalTime";
import { ProductArt, Thumb } from "@/components/ProductArt";
import { requireSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { env } from "@/lib/env";
import { fmt1, fmtInt, fmtMoney } from "@/lib/format";
import { ensureRegions, loadCategories, rankForBrand, recentSales } from "@/lib/merch/load";
import { ago, railFrom } from "@/lib/merch/rank";
import type { Call, RankedItem } from "@/lib/merch/types";
import { clearOverride, saveRules, setOverride } from "./actions";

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
  const [{ ranking, regions, policy }, categories, shop] = await Promise.all([
    rankForBrand(session.brandId, { regionCode, category }),
    loadCategories(session.brandId),
    queryOne<{ shop_domain: string }>(`select shop_domain from shops where brand_id = $1 and uninstalled_at is null limit 1`, [session.brandId]),
  ]);
  const region = ranking.region;
  const sales = await recentSales(session.brandId, region, regions, 14);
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
          <p className="subtitle">
            The order each region&apos;s shoppers see. A sale in a region puts that style at the top there within 30 seconds. Styles
            that need clearing get every {policy.clearEvery > 0 ? ordinal(policy.clearEvery) : "few"} place, and styles with broken
            sizes are held back until stock returns.
          </p>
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
          <div className="label">Set by hand</div>
          <div className="value">{fmtInt(overrides)}</div>
          <div className="delta">Pins, pushes, burials and hides {region ? `in ${region.name}` : "everywhere"}</div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">On the site now{region ? `, ${region.name}` : ""}</h2>
            <p className="subtitle">The first cards a shopper {region ? `in ${region.name}` : "anywhere"} sees in the Operator block on your Shopify theme.</p>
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
                  <ProductArt title={r.item.title} category={r.item.category} color={r.item.color} imageUrl={r.item.imageUrl} />
                  {r.badge && (
                    <span className={`badge ${r.badge.startsWith("Just sold") ? "hot" : ""}`}>
                      <span className="dot" />
                      {r.badge}
                    </span>
                  )}
                  <span className="pos">{String(r.position).padStart(2, "0")}</span>
                </div>
                <div className="card-body">
                  <h3>{r.item.title}</h3>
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
                  <Thumb title={s.title} color={s.color} imageUrl={s.imageUrl} />
                  <div>
                    <div>
                      {s.title}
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
            <details className="panel rules" open={false}>
              <summary>
                <span className="title">Rules</span>
                <span className="label">How the order is set</span>
              </summary>
              <form action={saveRules} className="rules-form">
                <label className="field">
                  <span className="label">A sale lifts a style for (hours)</span>
                  <input type="number" name="justSoldHours" defaultValue={policy.justSoldHours} min={1} max={168} />
                </label>
                <label className="field">
                  <span className="label">Top places for the latest sales</span>
                  <input type="number" name="justSoldSlots" defaultValue={policy.justSoldSlots} min={0} max={12} />
                </label>
                <label className="field">
                  <span className="label">Sales lose half their weight after (hours)</span>
                  <input type="number" name="halfLifeHours" defaultValue={policy.halfLifeHours} min={6} max={336} />
                </label>
                <label className="field">
                  <span className="label">Push the hottest (%)</span>
                  <input type="number" name="pushSharePct" defaultValue={Math.round(policy.pushShare * 100)} min={0} max={100} />
                </label>
                <label className="field">
                  <span className="label">Clear when cover is over (weeks)</span>
                  <input type="number" name="clearCoverWeeks" defaultValue={policy.clearCoverWeeks} min={1} max={104} />
                </label>
                <label className="field">
                  <span className="label">Give clearing styles every Nth place (0 = off)</span>
                  <input type="number" name="clearEvery" defaultValue={policy.clearEvery} min={0} max={50} />
                </label>
                <label className="field">
                  <span className="label">Hold back below this share of sizes (%)</span>
                  <input type="number" name="minSizeSharePct" defaultValue={Math.round(policy.minSizeShare * 100)} min={0} max={100} />
                </label>
                <label className="field">
                  <span className="label">Hold back below this many units online</span>
                  <input type="number" name="minUnits" defaultValue={policy.minUnits} min={0} max={1000} />
                </label>
                <label className="check">
                  <input type="checkbox" name="showBadges" defaultChecked={policy.showBadges} /> Show shoppers badges such as
                  &ldquo;Just sold in Ontario&rdquo;
                </label>
                <button className="btn small" type="submit" disabled={session.role === "member"}>
                  Save rules
                </button>
              </form>
            </details>
          </section>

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
              {!shop && <p className="label">Connect Shopify in Settings to switch it on.</p>}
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
                  <th className="right" title={`Units sold ${region ? `in ${region.name}` : "everywhere"} in the last 24 hours`}>
                    {region ? "Here" : "All"} 24 h
                  </th>
                  <th className="right">{region ? "Here" : "All"} 7 d</th>
                  {region && <th className="right">All 7 d</th>}
                  <th className="right">Sizes online</th>
                  <th className="right">Cover</th>
                  <th>Why, and your call</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Row key={r.item.key} r={r} regionCode={region?.code ?? null} regional={!!region} />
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
    </>
  );
}

function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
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

function Row({ r, regionCode, regional }: { r: RankedItem; regionCode: string | null; regional: boolean }) {
  const c = CALLS[r.call];
  const o = r.override;
  const scopeLabel = o ? (o.regionCode ? "here" : "everywhere") : "";
  return (
    <tr className={r.block === "hidden" ? "row-hidden" : ""}>
      <td className="right muted">{r.position || "—"}</td>
      <td className="style-cell">
        <div className="with-thumb top">
          <Thumb title={r.item.title} color={r.item.color} category={r.item.category} imageUrl={r.item.imageUrl} />
          <div>
            <div>{r.item.title}</div>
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
        {r.block === "just_sold" && <span className="tag good">Just sold</span>}
        {o && (
          <span className="tag">
            {OVERRIDE_TEXT[o.action]} {scopeLabel}
          </span>
        )}
      </td>
      <td className="right">{fmtInt(r.regionalUnits24h)}</td>
      <td className="right">{fmtInt(r.regionalUnits7d)}</td>
      {regional && <td className="right muted">{fmtInt(r.nationalUnits7d)}</td>}
      <td className={`right ${r.call === "pull" ? "bad-text" : ""}`}>
        {r.item.sizesOnline}/{r.item.sizesTotal}
        <div className="muted small-text">{fmtInt(r.item.unitsOnline)} units</div>
      </td>
      <td className="right nowrap">{r.coverWeeks === null ? <span className="muted">No sales</span> : `${fmt1(r.coverWeeks)} wk`}</td>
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
