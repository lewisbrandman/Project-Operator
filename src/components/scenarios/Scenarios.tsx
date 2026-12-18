"use client";

/**
 * Best, base and worst case, live. Anyone can try values and watch every case move;
 * owners and admins save them, and every tab and Finance then use the same set.
 */
import { useEffect, useMemo, useState, useTransition } from "react";
import { ScenarioChart, type CaseRange } from "@/components/Charts";
import { fmtMoney, fmtPct } from "@/lib/format";
import {
  CASE_LABEL,
  CASES,
  CHANNEL_LABEL,
  CHANNELS,
  DRIVER,
  DRIVERS,
  TABS,
  fmtDriver,
  fromInput,
  inputStep,
  measuredAssumptions,
  runCases,
  sensitivity,
  toInput,
  type Assumptions,
  type CaseName,
  type DriverDef,
  type DriverId,
  type DriverValues,
  type ForecastInput,
  type ForecastResult,
  type Swing,
  type TabId,
} from "@/lib/scenarios/model";

export type SaveAssumptions = (
  changes: { driver: DriverId; worst: number; base: number; best: number }[],
  resets: DriverId[],
) => Promise<{ ok: true } | { ok: false; error: string }>;

type Common = {
  input: ForecastInput;
  assumptions: Assumptions;
  canSave: boolean;
  save?: SaveAssumptions;
  /** Shown instead of saving, where saving isn't possible (the read-only preview). */
  note?: string;
  /** Maps an app path to where it lives (the preview serves pages as files). */
  hrefs?: Record<string, string>;
  /** Values someone was trying before the page reloaded, and a way to keep them (the preview). */
  initialDraft?: Draft;
  onDraftChange?: (draft: Draft) => void;
};

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const shortMoney = (v: number) => `${v < 0 ? "−" : ""}$${compact.format(Math.abs(v))}`;
const signedMoney = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}$${compact.format(Math.abs(v))}`;
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const EPS = 1e-9;

export type Draft = Record<DriverId, Record<CaseName, string>>;

function draftFrom(a: Record<DriverId, DriverValues>): Draft {
  return Object.fromEntries(DRIVERS.map((d) => [d.id, { worst: toInput(d, a[d.id].worst), base: toInput(d, a[d.id].base), best: toInput(d, a[d.id].best) }])) as Draft;
}

/** The values being tried, against what everyone shares. */
function useDraft(input: ForecastInput, assumptions: Assumptions, save?: SaveAssumptions, keep: { initial?: Draft; onChange?: (d: Draft) => void } = {}) {
  const signature = DRIVERS.map((d) => {
    const a = assumptions[d.id];
    return `${d.id}:${a.worst},${a.base},${a.best},${a.pinned}`;
  }).join("|");
  const [seen, setSeen] = useState(signature);
  const [draft, setDraft] = useState<Draft>(() => ({ ...draftFrom(assumptions), ...(keep.initial ?? {}) }));
  const onChange = keep.onChange;
  useEffect(() => onChange?.(draft), [draft, onChange]);
  const [resets, setResets] = useState<DriverId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  if (seen !== signature) {
    // Someone saved: start again from what everyone now shares.
    setSeen(signature);
    setDraft(draftFrom(assumptions));
    setResets([]);
  }
  const measured = useMemo(() => measuredAssumptions(input.measured), [input.measured]);
  const initial = useMemo(() => draftFrom(assumptions), [assumptions]);
  // An untouched box keeps the exact shared value; a typed one is read from the box.
  const typed = (id: DriverId, c: CaseName) => {
    const def = DRIVER[id];
    const now = fromInput(def, draft[id][c]);
    const was = fromInput(def, initial[id][c]);
    return now !== null && (was === null || Math.abs(now - was) > EPS) ? now : null;
  };
  const values = useMemo(
    () =>
      Object.fromEntries(
        DRIVERS.map((d) => [d.id, Object.fromEntries(CASES.map((c) => [c, typed(d.id, c) ?? assumptions[d.id][c]])) as DriverValues]),
      ) as Record<DriverId, DriverValues>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, assumptions, initial],
  );
  const changed = DRIVERS.filter((d) => resets.includes(d.id) || CASES.some((c) => typed(d.id, c) !== null)).map((d) => d.id);

  return {
    draft,
    values,
    changed,
    resets,
    error,
    saved,
    pending,
    set(id: DriverId, which: CaseName, text: string) {
      setDraft((d) => ({ ...d, [id]: { ...d[id], [which]: text } }));
      setResets((r) => r.filter((x) => x !== id));
      setSaved(false);
    },
    backToMeasured(id: DriverId) {
      const m = measured[id];
      setDraft((d) => ({ ...d, [id]: { worst: toInput(DRIVER[id], m.worst), base: toInput(DRIVER[id], m.base), best: toInput(DRIVER[id], m.best) } }));
      if (assumptions[id].pinned) setResets((r) => [...r.filter((x) => x !== id), id]);
      setSaved(false);
    },
    undo() {
      setDraft(draftFrom(assumptions));
      setResets([]);
      setError(null);
    },
    save(ids: DriverId[]) {
      if (!save) return;
      const mine = changed.filter((id) => ids.includes(id));
      const changes = mine.filter((id) => !resets.includes(id)).map((id) => ({ driver: id, ...values[id] }));
      const back = mine.filter((id) => resets.includes(id));
      setError(null);
      start(async () => {
        const result = await save(changes, back);
        if (result.ok) setSaved(true);
        else setError(result.error);
      });
    },
  };
}

type DraftState = ReturnType<typeof useDraft>;


/** The assumptions table: measured value, then worst, base and best to type over. */
function AssumptionsTable({ defs, state, input, assumptions, swings, base, groupByTab, hrefs }: {
  defs: DriverDef[];
  state: DraftState;
  input: ForecastInput;
  assumptions: Assumptions;
  swings: Swing[];
  base: { gm: number; openToBuy: number; closingStock: number };
  groupByTab: boolean;
  hrefs: Record<string, string>;
}) {
  const H = input.future.length;
  const groups = groupByTab ? TABS.map((t) => ({ tab: t, defs: defs.filter((d) => d.tab === t.id) })).filter((g) => g.defs.length) : [{ tab: null, defs }];
  return (
    <div className="table-wrap">
      <table className="assume-table">
        <thead>
          <tr>
            <th>Assumption</th>
            <th>Measured</th>
            {CASES.map((c) => (
              <th key={c} className="right">
                {CASE_LABEL[c]}
              </th>
            ))}
            <th className="right" title="Next weeks' gross margin with this assumption at its worst, then at its best, every other at base">
              Gross margin, worst · best
            </th>
            <th />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <GroupRows key={g.tab?.id ?? "all"} tab={g.tab} hrefs={hrefs}>
              {g.defs.map((d) => {
                const m = input.measured[d.id];
                const a = assumptions[d.id];
                const s = swings.find((x) => x.id === d.id);
                const off = m.value === null && !a.pinned;
                const order = state.values[d.id];
                const outOfOrder = d.higherIsBetter ? !(order.worst <= order.base && order.base <= order.best) : !(order.worst >= order.base && order.base >= order.best);
                return (
                  <tr key={d.id} className={state.changed.includes(d.id) ? "changed" : ""}>
                    <td className="assume-name">
                      <div>{d.label}</div>
                      <div className="small-text muted">{d.moves}</div>
                    </td>
                    <td className="assume-measured">
                      <div className="nowrap">{m.value === null ? "Not yet" : fmtDriver(d, m.value, { signed: d.id.startsWith("growth_") })}</div>
                      <div className="small-text muted">{m.basis}</div>
                    </td>
                    {CASES.map((c) => (
                      <td key={c} className="right">
                        <span className={`num-input${c === "base" ? " base" : ""}`}>
                          <input
                            type="number"
                            inputMode="decimal"
                            step={inputStep(d)}
                            aria-label={`${d.label}, ${CASE_LABEL[c].toLowerCase()} case`}
                            value={state.draft[d.id][c]}
                            disabled={off}
                            onChange={(e) => state.set(d.id, c, e.target.value)}
                          />
                          <span className="unit">{d.unit === "days" ? "days" : "%"}</span>
                        </span>
                      </td>
                    ))}
                    <td className="right nowrap">
                      {!s || off ? (
                        <span className="muted">—</span>
                      ) : Math.abs(s.gmSwing) < 1 ? (
                        Math.abs(s.worst.closingStock - base.closingStock) + Math.abs(s.best.closingStock - base.closingStock) >= 1 ? (
                          <span className="muted">
                            Stock at the end {signedMoney(s.worst.closingStock - base.closingStock)} · {signedMoney(s.best.closingStock - base.closingStock)}
                          </span>
                        ) : (
                          <span className="muted">Stock lands later; same by week {H}</span>
                        )
                      ) : (
                        <>
                          {signedMoney(s.worst.gm - base.gm)} · {signedMoney(s.best.gm - base.gm)}
                        </>
                      )}
                      {outOfOrder && <div className="small-text soon-text">Worst, base and best get put in order on save</div>}
                    </td>
                    <td className="nowrap small-text">
                      {state.resets.includes(d.id) ? (
                        <span className="muted">Back to measured on save</span>
                      ) : a.pinned ? (
                        <>
                          <span className="muted">Set{a.updatedBy ? ` by ${a.updatedBy}` : ""}{a.updatedAt ? `, ${dayLabel(a.updatedAt.slice(0, 10))}` : ""}</span>
                          <br />
                          <button type="button" className="link-button" onClick={() => state.backToMeasured(d.id)}>
                            Back to measured
                          </button>
                        </>
                      ) : (
                        <span className="muted">Follows the tab</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </GroupRows>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GroupRows({ tab, hrefs, children }: { tab: (typeof TABS)[number] | null; hrefs: Record<string, string>; children: React.ReactNode }) {
  return (
    <>
      {tab && (
        <tr className="group-row">
          <td colSpan={7}>
            <a href={hrefs[tab.href] ?? tab.href}>{tab.label}</a>
          </td>
        </tr>
      )}
      {children}
    </>
  );
}

function SaveBar({ state, ids, canSave, save, note }: { state: DraftState; ids: DriverId[]; canSave: boolean; save?: SaveAssumptions; note?: string }) {
  const n = state.changed.filter((id) => ids.includes(id)).length;
  return (
    <div className="save-bar">
      <div>
        {n > 0 ? (
          <strong>
            {n} assumption{n === 1 ? "" : "s"} changed. The cases above already show {n === 1 ? "it" : "them"}; nothing is saved yet.
          </strong>
        ) : state.saved ? (
          <span>Saved. Every tab and Finance now use these values.</span>
        ) : (
          <span className="muted">Every tab and Finance use one shared set of assumptions. Type over any value to try it.</span>
        )}
        {state.error && <div className="soon-text">{state.error}</div>}
        {note ? <div className="small-text muted">{note}</div> : !canSave ? <div className="small-text muted">Owners and admins can save; anyone can try values.</div> : null}
      </div>
      <div className="save-actions">
        <button type="button" className="btn small ghost" onClick={state.undo} disabled={n === 0}>
          Undo
        </button>
        <button type="button" className="btn small" onClick={() => state.save(ids)} disabled={n === 0 || !canSave || !save || state.pending}>
          {state.pending ? "Saving…" : "Save for every tab"}
        </button>
      </div>
    </div>
  );
}

function CaseTable({ cases }: { cases: Record<CaseName, ForecastResult> }) {
  const rows: { label: string; value: (r: ForecastResult) => React.ReactNode; note?: (r: ForecastResult) => React.ReactNode }[] = [
    {
      label: "Net sales",
      value: (r) => fmtMoney(r.totals.sales),
      note: (r) => (r.totals.vsLastYear === null ? null : `${r.totals.vsLastYear >= 0 ? "+" : ""}${Math.round(r.totals.vsLastYear * 100)}% on the same weeks last year`),
    },
    { label: "Gross margin", value: (r) => fmtMoney(r.totals.gm), note: (r) => (r.totals.gmPct === null ? null : `${(r.totals.gmPct * 100).toFixed(1)}% of sales`) },
    {
      label: "Stock at cost at the end",
      value: (r) => fmtMoney(r.totals.closingStock),
      note: (r) => (r.totals.stockOutWeek ? <span className="soon-text">Runs out the week of {dayLabel(r.totals.stockOutWeek)}</span> : null),
    },
    {
      label: "Open to buy",
      value: (r) => fmtMoney(r.totals.openToBuy),
      note: (r) => (r.totals.overBought > 0 ? `${fmtMoney(r.totals.overBought)} over-bought in some categories` : null),
    },
  ];
  return (
    <div className="panel table-wrap">
      <table className="case-table">
        <thead>
          <tr>
            <th />
            {CASES.map((c) => (
              <th key={c} className={`right${c === "base" ? " base" : ""}`}>
                {CASE_LABEL[c]} case
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <td>{row.label}</td>
              {CASES.map((c) => (
                <td key={c} className={`right${c === "base" ? " base" : ""}`}>
                  <div className="case-value">{row.value(cases[c])}</div>
                  {row.note && <div className="small-text muted">{row.note(cases[c])}</div>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each assumption at its worst and best, every other at base: the bars show what moves gross margin most. */
function Tornado({ swings, base, hrefs }: { swings: Swing[]; base: { gm: number; openToBuy: number }; hrefs: Record<string, string> }) {
  const shown = swings.filter((s) => Math.abs(s.gmSwing) >= 1);
  const max = Math.max(1, ...shown.flatMap((s) => [Math.abs(s.worst.gm - base.gm), Math.abs(s.best.gm - base.gm)]));
  const still = swings.filter((s) => Math.abs(s.gmSwing) < 1);
  return (
    <figure className="chart tornado">
      <div className="chart-legend" aria-hidden>
        <span>
          <i style={{ background: "#eb6263" }} />
          At its worst
        </span>
        <span>
          <i style={{ background: "#338ced" }} />
          At its best
        </span>
      </div>
      <table>
        <tbody>
          {shown.map((s) => {
            const d = DRIVER[s.id];
            const down = s.worst.gm - base.gm;
            const up = s.best.gm - base.gm;
            const tab = TABS.find((t) => t.id === d.tab)!;
            return (
              <tr key={s.id} title={`${d.label}: worst ${signedMoney(down)}, best ${signedMoney(up)} gross margin; open to buy ${signedMoney(s.worst.openToBuy - base.openToBuy)} / ${signedMoney(s.best.openToBuy - base.openToBuy)}`}>
                <td className="tornado-name">
                  {d.label}
                  <div className="small-text muted">
                    <a href={hrefs[tab.href] ?? tab.href}>{tab.label}</a>
                  </div>
                </td>
                <td className="tornado-bars">
                  <div className="tornado-track">
                    <span className="neg-label">{signedMoney(Math.min(down, up))}</span>
                    <span className="half left">
                      <span className="bar swing-down" style={{ width: `${(Math.abs(Math.min(down, up, 0)) / max) * 100}%` }} />
                    </span>
                    <span className="half right">
                      <span className="bar swing-up" style={{ width: `${(Math.max(down, up, 0) / max) * 100}%` }} />
                    </span>
                    <span className="pos-label">{signedMoney(Math.max(down, up))}</span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {still.length > 0 && (
        <p className="small-text muted tornado-note">
          {still.map((s) => DRIVER[s.id].label).join(", ")}: no effect on gross margin in these weeks; it moves when stock arrives, so stock at the end and open to buy.
        </p>
      )}
    </figure>
  );
}

function ranges(cases: Record<CaseName, ForecastResult>, pick: (w: ForecastResult["weeks"][number]) => number | null): CaseRange[] {
  return cases.base.weeks.map((w, i) => ({
    weekStart: w.weekStart,
    worst: pick(cases.worst.weeks[i]!) ?? 0,
    base: pick(w) ?? 0,
    best: pick(cases.best.weeks[i]!) ?? 0,
  }));
}

/** Finance: every case, the graphs, what moves them, and every assumption. */
export function ScenarioLab({ input, assumptions, canSave, save, note, hrefs = {}, initialDraft, onDraftChange }: Common) {
  const state = useDraft(input, assumptions, save, { initial: initialDraft, onChange: onDraftChange });
  const cases = useMemo(() => runCases(input, state.values), [input, state.values]);
  const sens = useMemo(() => sensitivity(input, state.values, cases.base), [input, state.values, cases.base]);
  const H = input.future.length;

  const margin = ranges(cases, (w) => w.gmPct);
  const pastMargin = input.history.map((h) => {
    const s = h.sales.reduce((a, b) => a + b, 0);
    return s > 0 ? (s - h.cogs) / s : null;
  });
  const pcts = [...pastMargin.filter((v): v is number => v !== null), ...margin.flatMap((m) => [m.worst, m.base, m.best])];
  const marginDomain: [number, number] = [
    Math.max(0, Math.floor((Math.min(...pcts) - 0.02) * 20) / 20),
    Math.min(1, Math.ceil((Math.max(...pcts) + 0.02) * 20) / 20),
  ];
  const weeklyCogs = cases.base.weeks.reduce((a, w) => a + w.cogs, 0) / Math.max(1, H);
  const hasStockHistory = input.history.some((h) => h.stockCost !== null);
  const stockHistory = hasStockHistory ? input.history.map((h) => ({ weekStart: h.weekStart, values: [h.stockCost] })) : [];

  return (
    <div className="scenario">
      <CaseTable cases={cases} />
      <div className="charts section-tight">
        <ScenarioChart
          id="sales"
          kind="bars"
          title="Net sales by week"
          series={CHANNELS.map((c) => CHANNEL_LABEL[c])}
          actual={input.history.map((h) => ({ weekStart: h.weekStart, values: h.sales }))}
          ahead={ranges(cases, (w) => w.total)}
          format={fmtMoney}
          axisFormat={shortMoney}
        />
        <ScenarioChart
          id="margin"
          kind="line"
          title="Gross margin by week"
          actual={input.history.map((h, i) => ({ weekStart: h.weekStart, values: [pastMargin[i] ?? null] }))}
          ahead={margin}
          format={(v) => `${(v * 100).toFixed(1)}%`}
          axisFormat={(v) => fmtPct(v)}
          labelFormat={(v) => `${(v * 100).toFixed(1)}%`}
          domain={marginDomain}
        />
      </div>
      <div className="charts section-tight">
        <ScenarioChart
          id="stock"
          kind="line"
          title={hasStockHistory ? "Stock at cost, start of each week" : "Stock at cost"}
          actual={stockHistory}
          ahead={ranges(cases, (w) => w.stockCost)}
          format={fmtMoney}
          axisFormat={shortMoney}
          reference={weeklyCogs > 0 ? { value: weeklyCogs * input.targetCoverWeeks, label: `${input.targetCoverWeeks} weeks of cover` } : undefined}
        />
        <Tornado swings={sens.swings} base={sens.base} hrefs={hrefs} />
      </div>
      <div className="section-head section-tight">
        <div>
          <h3 className="title small">Assumptions, by the tab that measures them</h3>
          <p className="subtitle">
            Each starts at what its tab measures today, with worst and best from how much it has moved. Type over any value: the cases,
            graphs and bars above follow as you type.
          </p>
        </div>
      </div>
      <div className="panel">
        <AssumptionsTable defs={DRIVERS} state={state} input={input} assumptions={assumptions} swings={sens.swings} base={sens.base} groupByTab hrefs={hrefs} />
        <SaveBar state={state} ids={DRIVERS.map((d) => d.id)} canSave={canSave} save={save} note={note} />
      </div>
    </div>
  );
}

/** A tab's own assumptions, with what they do to the next weeks, right where they are measured. */
export function AssumptionsPanel({ tab, input, assumptions, canSave, save, note, hrefs = {}, initialDraft, onDraftChange }: Common & { tab: TabId }) {
  const state = useDraft(input, assumptions, save, { initial: initialDraft, onChange: onDraftChange });
  const cases = useMemo(() => runCases(input, state.values), [input, state.values]);
  const sens = useMemo(() => sensitivity(input, state.values, cases.base), [input, state.values, cases.base]);
  const defs = DRIVERS.filter((d) => d.tab === tab);
  const H = input.future.length;
  return (
    <section className="section scenario-panel" id="assumptions">
      <div className="section-head">
        <div>
          <h2 className="title">What this tab tells the forecast</h2>
          <p className="subtitle">
            Finance draws a best, base and worst case for the next {H} weeks from every tab. These are this tab&apos;s part, measured
            from its own results. Change them here or in Finance; it is one shared set.
          </p>
        </div>
        <a className="label" href={`${hrefs["/finance"] ?? "/finance"}#cases`}>
          Every case in Finance →
        </a>
      </div>
      <div className="panel">
        <div className="case-strip">
          <span className="label">Next {H} weeks</span>
          {CASES.map((c) => (
            <span key={c} className={c === "base" ? "base" : ""}>
              <span className="muted">{CASE_LABEL[c]}</span> {fmtMoney(cases[c].totals.sales)} net sales ·{" "}
              {cases[c].totals.gmPct === null ? "—" : `${(cases[c].totals.gmPct! * 100).toFixed(1)}%`} margin
            </span>
          ))}
        </div>
        <AssumptionsTable defs={defs} state={state} input={input} assumptions={assumptions} swings={sens.swings} base={sens.base} groupByTab={false} hrefs={hrefs} />
        <SaveBar state={state} ids={defs.map((d) => d.id)} canSave={canSave} save={save} note={note} />
      </div>
    </section>
  );
}
