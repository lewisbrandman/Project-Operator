import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { query, queryOne } from "@/lib/db";
import { fmt1, fmtDate, fmtInt } from "@/lib/format";
import { approve, discard, saveLine } from "../actions";
import { Thumb } from "@/components/ProductArt";

export const metadata = { title: "Allocation run" };

// Short pages: a run can hold thousands of lines, and each line is tall.
const PAGE_SIZE = 60;

// Sizes in wearing order (XS before S before M), then anything else alphabetically.
const SIZE_ORDER = "array_position(array['XXS','XS','S','M','L','XL','XXL','2XL','XXXL','3XL'], upper(v.size)), v.size";

type Line = {
  id: string;
  store: string;
  grade: string | null;
  option: string;
  title: string;
  color: string | null;
  category: string | null;
  image_url: string | null;
  size: string;
  sku: string | null;
  source: string;
  proposed_qty: number;
  approved_qty: number | null;
  status: "proposed" | "approved" | "rejected";
  reason: string;
  flags: string[];
  metrics: { rate?: number; onHand?: number; inTransit?: number; min?: number; max?: number };
  edit_reason: string | null;
};

const FLAG_TEXT: Record<string, string> = { rationed: "Short", large: "Large move" };

export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<{ group?: string; only?: string; page?: string }>;
}) {
  const session = await requireSession();
  const { runId } = await params;
  const sp = await searchParams;
  const group = sp.group === "style" ? "style" : "store";
  const onlyExceptions = sp.only === "exceptions";
  const page = Math.max(1, Number(sp.page) || 1);

  if (!/^[0-9a-f-]{36}$/i.test(runId)) notFound();
  const run = await queryOne<{
    id: string;
    kind: string;
    status: string;
    created_at: Date;
    summary: { lines: number; units: number; stores: number; unitsShort: number; rationedVariants: number };
    params: { haveSnapshots?: boolean };
  }>(`select id, kind, status, created_at, summary, params from allocation_runs where id = $1 and brand_id = $2`, [
    runId,
    session.brandId,
  ]);
  if (!run) notFound();

  const counts = await queryOne<{ total: number; exceptions: number; edited: number; rejected: number; approved_units: number }>(
    `select count(*)::int as total,
            count(*) filter (where cardinality(flags) > 0)::int as exceptions,
            count(*) filter (where approved_qty is not null and approved_qty <> proposed_qty and approved_qty > 0)::int as edited,
            count(*) filter (where status = 'rejected')::int as rejected,
            coalesce(sum(coalesce(approved_qty, proposed_qty)) filter (where status <> 'rejected'), 0)::int as approved_units
       from allocation_lines where run_id = $1`,
    [runId],
  );

  // Groups with the most exceptions come first, and within a group, its exceptions.
  const orderBy =
    group === "store"
      ? `count(*) filter (where cardinality(al.flags) > 0) over (partition by al.to_location_id) desc, lt.name, cardinality(al.flags) > 0 desc, p.title, v.color, ${SIZE_ORDER}`
      : `count(*) filter (where cardinality(al.flags) > 0) over (partition by v.product_id, v.color) desc, p.title, v.color, cardinality(al.flags) > 0 desc, lt.name, ${SIZE_ORDER}`;
  const lines = await query<Line>(
    `select al.id, lt.name as store, lt.grade, case when v.color is null then p.title else p.title || ' / ' || v.color end as option,
            p.title, v.color, coalesce(p.category, p.product_type) as category, p.image_url,
            coalesce(v.size, 'One size') as size, v.sku, lf.name as source, al.proposed_qty, al.approved_qty, al.status,
            al.reason, al.flags, al.metrics, al.edit_reason
       from allocation_lines al
       join locations lt on lt.id = al.to_location_id
       join locations lf on lf.id = al.from_location_id
       join variants v on v.id = al.variant_id
       join products p on p.id = v.product_id
      where al.run_id = $1 ${onlyExceptions ? "and cardinality(al.flags) > 0" : ""}
      order by ${orderBy}
      limit $2 offset $3`,
    [runId, PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );

  const transfers =
    run.status === "in_review"
      ? []
      : await query<{ id: string; status: string; payload: { transfer: { referenceName: string; lineItems: unknown[] } }; result: { transfer?: { name?: string }; note?: string } | null; error: string | null }>(
          `select id, status, payload, result, error from actions where subject = $1 order by created_at`,
          [`allocation_run:${runId}`],
        );

  const editable = run.status === "in_review";
  const shown = onlyExceptions ? counts!.exceptions : counts!.total;
  const pages = Math.max(1, Math.ceil(shown / PAGE_SIZE));
  const link = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const merged = { group, only: onlyExceptions ? "exceptions" : undefined, page: String(page), ...changes };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "page" && v === "1")) next.set(k, v);
    return `/allocation/${runId}?${next.toString()}`;
  };

  const pager =
    pages > 1 ? (
      <div className="pager">
        <span>
          Page {page} of {pages} · {fmtInt(shown)} lines
        </span>
        <span className="actions">
          {page > 1 && (
            <a className="btn ghost small" href={link({ page: String(page - 1) })}>
              Previous
            </a>
          )}
          {page < pages && (
            <a className="btn ghost small" href={link({ page: String(page + 1) })}>
              Next
            </a>
          )}
        </span>
      </div>
    ) : null;

  let lastGroup = "";
  return (
    <>
      <p className="label">
        <Link href="/allocation">Allocation</Link> / {run.kind === "replenishment" ? "Replenishment" : "New drops"} · {fmtDate(run.created_at)}
      </p>
      <div className="section-head" style={{ marginTop: 8 }}>
        <div>
          <h1 className="display">{run.kind === "replenishment" ? "This week's replenishment" : "New drop allocation"}</h1>
          <p className="subtitle">
            {editable
              ? "Change any quantity (zero removes the line) and note why: edits feed the next run. Approving creates one Shopify transfer per store, ready to ship."
              : "This run has been decided. Transfers and their status are listed below."}
          </p>
        </div>
        {editable && (
          <div className="actions">
            <form action={discard}>
              <input type="hidden" name="runId" value={run.id} />
              <button className="btn danger" type="submit">
                Discard
              </button>
            </form>
            <form action={approve}>
              <input type="hidden" name="runId" value={run.id} />
              <button className="btn" type="submit" disabled={counts!.total === 0}>
                Approve {fmtInt(counts!.approved_units)} units
              </button>
            </form>
          </div>
        )}
      </div>

      {run.kind === "replenishment" && run.params.haveSnapshots === false && (
        <div className="notice" style={{ marginBottom: 16 }}>
          <strong>Stock history is still building.</strong> Until Operator has a few weeks of stock snapshots, it treats every
          week as in stock, so sizes that sold out may look slower than they are.
        </div>
      )}

      <div className="tiles">
        <div className="tile">
          <div className="label">Units</div>
          <div className="value">{fmtInt(run.summary.units)}</div>
          <div className="delta">{fmtInt(run.summary.lines)} lines</div>
        </div>
        <div className="tile">
          <div className="label">Stores</div>
          <div className="value">{fmtInt(run.summary.stores)}</div>
        </div>
        <div className="tile">
          <div className="label">Exceptions</div>
          <div className="value">{fmtInt(counts!.exceptions)}</div>
          <div className="delta">Short or large moves</div>
        </div>
        <div className="tile">
          <div className="label">Units short</div>
          <div className="value">{fmtInt(run.summary.unitsShort)}</div>
          <div className="delta">{fmtInt(run.summary.rationedVariants)} sizes rationed</div>
        </div>
        <div className="tile">
          <div className="label">Your edits</div>
          <div className="value">{fmtInt(counts!.edited + counts!.rejected)}</div>
          <div className="delta">
            {fmtInt(counts!.edited)} changed · {fmtInt(counts!.rejected)} removed
          </div>
        </div>
      </div>

      {transfers.length > 0 && (
        <section className="section">
          <h2 className="title" style={{ marginBottom: 16 }}>
            Transfers
          </h2>
          <div className="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Transfer</th>
                  <th className="right">Lines</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((t) => (
                  <tr key={t.id}>
                    <td>{t.payload.transfer.referenceName}</td>
                    <td className="right">{t.payload.transfer.lineItems.length}</td>
                    <td>
                      <span className={`dot ${t.status === "succeeded" ? "good" : t.status === "failed" ? "bad" : "warn"}`} />
                      {t.status === "succeeded" ? "Created in Shopify" : t.status === "skipped" ? "Recorded only" : t.status}
                    </td>
                    <td className="reason">{t.error ?? t.result?.transfer?.name ?? t.result?.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <div className="actions">
            <div className="segmented" role="group" aria-label="Group lines">
              <a className={group === "store" ? "on" : ""} href={link({ group: "store", page: "1" })}>
                By store
              </a>
              <a className={group === "style" ? "on" : ""} href={link({ group: "style", page: "1" })}>
                By style
              </a>
            </div>
            <div className="segmented" role="group" aria-label="Filter lines">
              <a className={!onlyExceptions ? "on" : ""} href={link({ only: undefined, page: "1" })}>
                All lines
              </a>
              <a className={onlyExceptions ? "on" : ""} href={link({ only: "exceptions", page: "1" })}>
                Exceptions
              </a>
            </div>
          </div>
          <span className="label">{group === "store" ? "Stores" : "Styles"} with the most exceptions first</span>
        </div>

        <div className="panel table-wrap">
          {pager}
          <table>
            <thead>
              <tr>
                <th>{group === "store" ? "Style and colour" : "Store"}</th>
                <th>Size</th>
                <th className="right">Sells / wk</th>
                <th className="right">Has</th>
                <th className="right">{run.kind === "replenishment" ? "Min – max" : "Target"}</th>
                <th className="right">Proposed</th>
                <th>Why</th>
                <th>{editable ? "Send" : "Approved"}</th>
              </tr>
            </thead>
            <tbody>
              {lines.flatMap((l) => {
                const groupKey = group === "store" ? `${l.store}` : l.option;
                const rows = [];
                if (groupKey !== lastGroup) {
                  lastGroup = groupKey;
                  rows.push(
                    <tr className="group-row" key={`g-${l.id}`}>
                      <td colSpan={8}>
                        {group === "store" ? (
                          groupKey
                        ) : (
                          <div className="with-thumb">
                            <Thumb title={l.title} color={l.color} category={l.category} imageUrl={l.image_url} />
                            <span>{groupKey}</span>
                          </div>
                        )}
                        {group === "store" && l.grade ? <span className="tag" style={{ marginLeft: 10 }}>Grade {l.grade}</span> : null}
                      </td>
                    </tr>,
                  );
                }
                const has = (l.metrics.onHand ?? 0) + (l.metrics.inTransit ?? 0);
                rows.push(
                  <tr key={l.id}>
                    <td>
                      {group === "store" ? l.option : l.store}
                      <div className="muted" style={{ fontSize: 12 }}>
                        {l.sku ?? ""} from {l.source}
                      </div>
                    </td>
                    <td>{l.size}</td>
                    <td className="right">{l.metrics.rate ? fmt1(l.metrics.rate) : "–"}</td>
                    <td className="right">{fmtInt(has)}</td>
                    <td className="right">
                      {run.kind === "replenishment" ? `${l.metrics.min ?? 0} – ${l.metrics.max ?? 0}` : (l.metrics.max ?? 0)}
                    </td>
                    <td className="right">{l.proposed_qty}</td>
                    <td>
                      {l.flags.map((f) => (
                        <span key={f} className={`tag ${f === "rationed" ? "bad" : "warn"}`}>
                          {FLAG_TEXT[f] ?? f}
                        </span>
                      ))}
                      <div className="reason">{l.reason}</div>
                      {l.edit_reason && <div className="reason">Edit: {l.edit_reason}</div>}
                    </td>
                    <td>
                      {editable ? (
                        <form action={saveLine} className="inline-form">
                          <input type="hidden" name="lineId" value={l.id} />
                          <input type="hidden" name="runId" value={run.id} />
                          <input
                            type="number"
                            name="approvedQty"
                            min={0}
                            defaultValue={l.approved_qty ?? l.proposed_qty}
                            aria-label={`Units to send to ${l.store}`}
                          />
                          <input className="reason-input" name="editReason" placeholder="Reason" defaultValue={l.edit_reason ?? ""} />
                          <button className="btn ghost small" type="submit">
                            Save
                          </button>
                        </form>
                      ) : (
                        <span className="num">
                          {l.status === "rejected" ? "Removed" : (l.approved_qty ?? l.proposed_qty)}
                        </span>
                      )}
                    </td>
                  </tr>,
                );
                return rows;
              })}
              {lines.length === 0 && (
                <tr>
                  <td colSpan={8} className="empty">
                    {onlyExceptions ? "No exceptions in this run." : "Nothing to send: every store is above its minimum."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {pager}
        </div>
      </section>
    </>
  );
}
