import { requireSession } from "@/lib/auth";
import { loadPolicy } from "@/lib/allocation/load";
import { GRADES } from "@/lib/allocation/types";
import { query, queryOne } from "@/lib/db";
import { fmtDate, fmtInt } from "@/lib/format";
import { connectShop, removeLogo, saveLogo, saveProfile, syncNow, updateLocation, updatePolicy } from "./actions";
import { FOR_TAGS, MAKES_TAGS } from "@/lib/tags";
import { HOME_COUNTRIES } from "@/lib/countries";
import { brandLogo } from "@/lib/brands";
import { INPUTS, inputStates, TAB_INPUTS, TAB_NAME, type TabKey } from "@/lib/inputs";

export const metadata = { title: "Settings" };

const ERRORS: Record<string, string> = {
  invalid_shop: "That doesn't look like a Shopify store address. Use your-store.myshopify.com.",
  invalid_callback: "Shopify's reply couldn't be verified. Try connecting again.",
  invalid_state: "The connection request expired. Try connecting again.",
  shop_belongs_to_another_brand: "That Shopify store is already connected to another brand.",
  not_connected: "Connect a Shopify store first.",
  demo_brand: "The demo brand can't connect to Shopify.",
  logo_empty: "Choose a logo file first.",
  logo_type: "Use an SVG, PNG, JPEG or WebP file.",
  logo_size: "That logo is over 200 KB. Use a smaller file.",
  site_url: "That shop address doesn't look right. Use something like www.yourbrand.com.",
};

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; connected?: string; sync?: string; saved?: string; profile?: string }>;
}) {
  const session = await requireSession();
  const sp = await searchParams;
  const [states, shop, locations, bulk, policy, logo, profile] = await Promise.all([
    inputStates(session.brandId),
    queryOne<{ shop_domain: string; installed_at: Date; last_synced_at: Date | null; scopes: string | null }>(
      `select shop_domain, installed_at, last_synced_at, scopes from shops
        where brand_id = $1 and uninstalled_at is null order by installed_at desc limit 1`,
      [session.brandId],
    ),
    query<{ id: string; name: string; kind: string; grade: string | null; grade_locked: boolean; city: string | null; stock: number }>(
      `select l.id, l.name, l.kind, l.grade, l.grade_locked, l.city, coalesce(sum(greatest(il.available, 0)), 0)::int as stock
         from locations l left join inventory_levels il on il.location_id = l.id
        where l.brand_id = $1 group by l.id order by l.kind, l.name`,
      [session.brandId],
    ),
    query<{ kind: string; status: string; ingested_at: Date | null; created_at: Date; object_count: string | null }>(
      `select distinct on (kind) kind, status, ingested_at, created_at, object_count
         from bulk_operations where brand_id = $1 order by kind, created_at desc`,
      [session.brandId],
    ),
    loadPolicy(session.brandId),
    brandLogo(session.brandId),
    queryOne<{ tags: string[]; country: string | null; site_url: string | null }>(`select tags, country, site_url from brands where id = $1`, [session.brandId]),
  ]);
  const tags = new Set(profile?.tags ?? []);
  const canEdit = session.role !== "member";

  return (
    <>
      <h1 className="display">Settings</h1>

      {sp.error && (
        <div className="notice bad" style={{ marginTop: 16 }}>
          {ERRORS[sp.error] ?? "Something went wrong."}
        </div>
      )}
      {sp.connected && (
        <div className="notice good" style={{ marginTop: 16 }}>
          <strong>Shopify is connected.</strong> The first sync has started; products, stock and a year of orders arrive over the next few minutes.
        </div>
      )}
      {sp.sync && (
        <div className="notice good" style={{ marginTop: 16 }}>
          Sync queued.
        </div>
      )}
      {sp.saved && (
        <div className="notice good" style={{ marginTop: 16 }}>
          Allocation rules saved. The next run uses them.
        </div>
      )}


      <section className="section" id="brand">
        <div className="section-head">
          <h2 className="title">Brand</h2>
        </div>
        <div className="panel brand-settings">
          <span className="brand-logo large">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo ? <img src={logo} alt={`${session.brandName} logo`} /> : <span>{session.brandName.slice(0, 1)}</span>}
          </span>
          <div>
            <strong>{session.brandName}</strong>
            <div className="muted small-text">Logo shows after [operator] at the top of every page</div>
          </div>
          {canEdit && (
            <div className="brand-settings-actions">
              <form action={saveLogo} className="actions">
                <input type="file" name="logo" accept="image/svg+xml,image/png,image/jpeg,image/webp" required />
                <button className="btn small" type="submit">
                  {logo ? "Replace logo" : "Add logo"}
                </button>
              </form>
              {logo && (
                <form action={removeLogo}>
                  <button className="btn small ghost" type="submit">
                    Remove
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
        <form action={saveProfile} className="panel profile-form" id="profile">
          <fieldset disabled={!canEdit}>
            <div className="profile-group">
              <span className="label">Who you dress</span>
              <div className="tag-checks">
                {Object.entries(FOR_TAGS).map(([k, v]) => (
                  <label key={k} className="tag-check">
                    <input type="checkbox" name="tags" value={k} defaultChecked={tags.has(k)} />
                    <span>{v}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="profile-group">
              <span className="label">What you make</span>
              <div className="tag-checks">
                {Object.entries(MAKES_TAGS).map(([k, v]) => (
                  <label key={k} className="tag-check">
                    <input type="checkbox" name="tags" value={k} defaultChecked={tags.has(k)} />
                    <span>{v}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="profile-row">
              <label className="field">
                <span className="label">Home country</span>
                <select name="country" defaultValue={profile?.country ?? ""}>
                  <option value="">Choose</option>
                  {HOME_COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="label">Shop address</span>
                <input type="text" name="site_url" defaultValue={profile?.site_url ?? ""} placeholder="www.yourbrand.com" maxLength={200} />
              </label>
              {canEdit && (
                <button className="btn small" type="submit">
                  Save
                </button>
              )}
            </div>
            {sp.profile && <div className="muted small-text">Saved. Suppliers and Finance now show what suits you.</div>}
          </fieldset>
        </form>
      </section>

      <section className="section" id="data">
        <div className="section-head">
          <h2 className="title">Data</h2>
          <span className="label">Seven inputs · every tab runs on them</span>
        </div>
        <div className="panel table-wrap">
          <table className="middle input-grid">
            <thead>
              <tr>
                <th>Input</th>
                <th>From</th>
                <th>This brand</th>
                {(Object.keys(TAB_NAME) as TabKey[]).map((t) => (
                  <th key={t} className="right">
                    {TAB_NAME[t]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {INPUTS.map((input) => {
                const st = states[input.id];
                return (
                  <tr key={input.id}>
                    <td>
                      <strong>{input.name}</strong>
                      <div className="reason">{input.holds}</div>
                    </td>
                    <td className="muted nowrap">{input.from}</td>
                    <td>
                      <span className={`dot ${st.state === "ready" ? "good" : st.state === "partial" ? "warn" : "bad"}`} />
                      {st.note}
                    </td>
                    {(Object.keys(TAB_NAME) as TabKey[]).map((t) => (
                      <td key={t} className="right">
                        {TAB_INPUTS[t].includes(input.id) ? "●" : <span className="muted">·</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="section">
        <h2 className="title" style={{ marginBottom: 16 }}>
          Shopify
        </h2>
        <div className="panel" style={{ padding: 22 }}>
          {session.isDemoBrand ? (
            <div className="muted">
              This is the demo brand, so it can&apos;t connect to Shopify. Create your own brand with{" "}
              <code>npm run user:create</code> and connect from there.
            </div>
          ) : shop ? (
            <div className="section-head" style={{ marginBottom: 0 }}>
              <div>
                <div>
                  <span className="dot good" />
                  Connected to <strong>{shop.shop_domain}</strong> since {fmtDate(shop.installed_at)}
                </div>
                <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                  Last sync {shop.last_synced_at ? fmtDate(shop.last_synced_at) : "not run yet"}
                  {bulk.map((b) => ` · ${b.kind}: ${b.ingested_at ? `${fmtInt(Number(b.object_count ?? 0))} rows` : b.status.toLowerCase()}`).join("")}
                </div>
              </div>
              {canEdit && (
                <form action={syncNow}>
                  <button className="btn ghost" type="submit">
                    Sync now
                  </button>
                </form>
              )}
            </div>
          ) : (
            <form action={connectShop} className="actions">
              <input name="shop" placeholder="your-store.myshopify.com" style={{ minWidth: 280 }} disabled={!canEdit} required />
              <button className="btn" type="submit" disabled={!canEdit}>
                Connect Shopify
              </button>
              <span className="muted" style={{ fontSize: 13 }}>
                Operator reads products, stock, locations and orders, and creates stock transfers only when you approve them.
              </span>
            </form>
          )}
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="title">Locations</h2>
          <span className="label">Grades refresh on every run unless you fix one</span>
        </div>
        <div className="panel table-wrap">
          <table>
            <thead>
              <tr>
                <th>Location</th>
                <th className="right">Available units</th>
                <th>Kind and grade</th>
              </tr>
            </thead>
            <tbody>
              {locations.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.name}
                    {l.city ? <div className="muted" style={{ fontSize: 12 }}>{l.city}</div> : null}
                  </td>
                  <td className="right">{fmtInt(l.stock)}</td>
                  <td>
                    <form action={updateLocation} className="inline-form">
                      <input type="hidden" name="locationId" value={l.id} />
                      <select name="kind" defaultValue={l.kind} aria-label={`Kind of ${l.name}`} disabled={!canEdit}>
                        <option value="store">Store</option>
                        <option value="warehouse">Warehouse</option>
                        <option value="online">Online only</option>
                        <option value="other">Other (ignored)</option>
                      </select>
                      {l.kind === "store" ? (
                        <select
                          name="grade"
                          defaultValue={l.grade_locked && l.grade ? l.grade : "auto"}
                          aria-label={`Grade of ${l.name}`}
                          disabled={!canEdit}
                        >
                          <option value="auto">Grade {l.grade ?? "–"} (automatic)</option>
                          {GRADES.map((g) => (
                            <option key={g} value={g}>
                              Fix at {g}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input type="hidden" name="grade" value="auto" />
                      )}
                      {canEdit && (
                        <button className="btn ghost small" type="submit">
                          Save
                        </button>
                      )}
                    </form>
                  </td>
                </tr>
              ))}
              {locations.length === 0 && (
                <tr>
                  <td colSpan={3} className="empty">
                    Locations appear after the first Shopify sync.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <h2 className="title">Allocation rules</h2>
          </div>
        </div>
        <form action={updatePolicy} className="panel" style={{ padding: 22, display: "grid", gap: 24 }}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Grade</th>
                  <th>Min weeks of cover</th>
                  <th>Max weeks of cover</th>
                  <th>Display minimum per core size</th>
                  <th>New drop units per style and colour</th>
                </tr>
              </thead>
              <tbody>
                {GRADES.map((g) => (
                  <tr key={g}>
                    <td>{g}</td>
                    <td>
                      <input type="number" name={`minWeeks_${g}`} step="0.5" min={0} defaultValue={policy.cover[g].minWeeks} disabled={!canEdit} />
                    </td>
                    <td>
                      <input type="number" name={`maxWeeks_${g}`} step="0.5" min={0} defaultValue={policy.cover[g].maxWeeks} disabled={!canEdit} />
                    </td>
                    <td>
                      <input type="number" name={`minDisplay_${g}`} min={0} defaultValue={policy.cover[g].minDisplay} disabled={!canEdit} />
                    </td>
                    <td>
                      <input type="number" name={`firstUnits_${g}`} min={0} defaultValue={policy.firstAllocation.unitsPerOption[g]} disabled={!canEdit} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="form-grid">
            <label className="field">
              <span className="label">Web reserve, weeks of online sales</span>
              <input type="number" name="webReserveWeeks" step="0.5" min={0} defaultValue={policy.supply.webReserveWeeks} disabled={!canEdit} />
            </label>
            <label className="field">
              <span className="label">New drop held back, %</span>
              <input type="number" name="holdbackPct" min={0} max={100} defaultValue={Math.round(policy.firstAllocation.holdbackShare * 100)} disabled={!canEdit} />
            </label>
            <label className="field">
              <span className="label">Flag lines of this many units</span>
              <input type="number" name="largeMoveUnits" min={1} defaultValue={policy.review.largeMoveUnits} disabled={!canEdit} />
            </label>
          </div>
          {canEdit && (
            <div>
              <button className="btn" type="submit">
                Save rules
              </button>
            </div>
          )}
        </form>
      </section>
    </>
  );
}
