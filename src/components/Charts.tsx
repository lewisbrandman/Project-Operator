/**
 * Small server-rendered SVG charts in the navy system. One y-axis each; a
 * legend whenever there is more than one series; hover titles on every mark.
 * Channel colours are categorical slots 1 to 3, checked for colour-blind
 * separation and contrast on the navy surface.
 */

export const SERIES = ["#338ced", "#e76624", "#00a888"] as const;

const W = 620;
const H = 240;
const PAD = { top: 12, right: 12, bottom: 28, left: 52 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dateLabel = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export type StackedWeek = { weekStart: Date; values: number[] };

/** Weekly totals stacked by series, 2px gaps between segments, rounded tops. */
export function StackedWeeklyBars({ weeks, series, title }: { weeks: StackedWeek[]; series: string[]; title: string }) {
  const max = niceMax(Math.max(0, ...weeks.map((w) => w.values.reduce((a, b) => a + b, 0))));
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const slot = iw / Math.max(1, weeks.length);
  const bw = Math.max(4, Math.min(22, slot - 4));
  const y = (v: number) => PAD.top + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return (
    <figure className="chart">
      <div className="chart-legend" aria-hidden>
        {series.map((s, i) => (
          <span key={s}>
            <i style={{ background: SERIES[i] }} />
            {s}
          </span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} className="axis" textAnchor="end">
              {short.format(t)}
            </text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const x = PAD.left + i * slot + (slot - bw) / 2;
          let base = 0;
          const total = w.values.reduce((a, b) => a + b, 0);
          const lastIndex = w.values.reduce((last, v, k) => (v > 0 ? k : last), -1);
          return (
            <g key={w.weekStart.toISOString()}>
              <title>
                {`Week of ${dateLabel(w.weekStart)}: ${money.format(total)}\n` +
                  series.map((s, k) => `${s} ${money.format(w.values[k] ?? 0)}`).join("\n")}
              </title>
              <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={ih} className="hit" />
              {w.values.map((v, k) => {
                if (v <= 0) return null;
                const y0 = y(base);
                base += v;
                const y1 = y(base) + (k === lastIndex ? 0 : 2);
                const h = Math.max(0, y0 - y1);
                if (k !== lastIndex) return <rect key={k} x={x} y={y1} width={bw} height={h} fill={SERIES[k]} />;
                const r = Math.min(4, bw / 2, h);
                return (
                  <path
                    key={k}
                    fill={SERIES[k]}
                    d={`M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z`}
                  />
                );
              })}
              {i % 4 === 0 && (
                <text x={x + bw / 2} y={H - 8} className="axis" textAnchor="middle">
                  {dateLabel(w.weekStart)}
                </text>
              )}
            </g>
          );
        })}
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="baseline" />
      </svg>
    </figure>
  );
}

/** One measure over the weeks, as a 2px line with hover points. */
export function WeeklyLine({ points, title, format, domain }: { points: { weekStart: Date; value: number | null }[]; title: string; format: (v: number) => string; domain?: [number, number] }) {
  const values = points.map((p) => p.value).filter((v): v is number => v !== null);
  const lo = domain?.[0] ?? Math.min(...values, 0);
  const hi = domain?.[1] ?? niceMax(Math.max(...values, 0));
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const slot = iw / Math.max(1, points.length);
  const x = (i: number) => PAD.left + i * slot + slot / 2;
  const y = (v: number) => PAD.top + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const path = points
    .map((p, i) => (p.value === null ? null : `${x(i)},${y(p.value)}`))
    .filter(Boolean)
    .map((pt, i) => `${i ? "L" : "M"}${pt}`)
    .join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + t * (hi - lo));
  const last = [...points].reverse().find((p) => p.value !== null);
  const lastIndex = last ? points.lastIndexOf(last) : -1;
  return (
    <figure className="chart">
      <div className="chart-legend" aria-hidden>
        <span className="muted">{title}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} className="axis" textAnchor="end">
              {format(t)}
            </text>
          </g>
        ))}
        <path d={path} className="line" />
        {points.map((p, i) =>
          p.value === null ? null : (
            <g key={i}>
              <title>{`Week of ${dateLabel(p.weekStart)}: ${format(p.value)}`}</title>
              <rect x={x(i) - slot / 2} y={PAD.top} width={slot} height={ih} className="hit" />
              <circle cx={x(i)} cy={y(p.value)} r={i === lastIndex ? 4 : 2.5} className="point" />
              {i % 4 === 0 && (
                <text x={x(i)} y={H - 8} className="axis" textAnchor="middle">
                  {dateLabel(p.weekStart)}
                </text>
              )}
            </g>
          ),
        )}
        {last && (
          <text x={x(lastIndex) - 8} y={y(last.value!) - 10} className="axis strong" textAnchor="end">
            {format(last.value!)}
          </text>
        )}
      </svg>
    </figure>
  );
}

/**
 * Cohort bands for revenue by when customers first bought: one blue ramp,
 * dark to light from the oldest band to the newest (checked as an ordinal ramp
 * on the navy surface), and a grey for sales with no customer record.
 */
export const COHORT_RAMP = ["#1b64be", "#257de0", "#519ced", "#84b9f3", "#b6d5f8"] as const;
export const NO_RECORD = "#7d8eaa";

export type StackedBar = { label: string; title: string; values: number[] };

/** Bars stacked by series with their own colours, labelled every `every` bars. */
export function StackedBars({ bars, series, colors, title, every = 3, format = (v: number) => money.format(v) }: { bars: StackedBar[]; series: string[]; colors: readonly string[]; title: string; every?: number; format?: (v: number) => string }) {
  const max = niceMax(Math.max(0, ...bars.map((b) => b.values.reduce((a, c) => a + c, 0))));
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const slot = iw / Math.max(1, bars.length);
  const bw = Math.max(4, Math.min(22, slot - 4));
  const y = (v: number) => PAD.top + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return (
    <figure className="chart">
      <div className="chart-legend wrap" aria-hidden>
        {series.map((s, i) => (
          <span key={s}>
            <i style={{ background: colors[i] }} />
            {s}
          </span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} className="axis" textAnchor="end">
              {short.format(t)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const x = PAD.left + i * slot + (slot - bw) / 2;
          let base = 0;
          const total = b.values.reduce((a, c) => a + c, 0);
          const lastIndex = b.values.reduce((last, v, k) => (v > 0 ? k : last), -1);
          return (
            <g key={b.label + i}>
              <title>{`${b.title}: ${format(total)}\n` + series.map((s, k) => `${s} ${format(b.values[k] ?? 0)}`).join("\n")}</title>
              <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={ih} className="hit" />
              {b.values.map((v, k) => {
                if (v <= 0) return null;
                const y0 = y(base);
                base += v;
                const y1 = y(base) + (k === lastIndex ? 0 : 2);
                const h = Math.max(0, y0 - y1);
                if (k !== lastIndex) return <rect key={k} x={x} y={y1} width={bw} height={h} fill={colors[k]} />;
                const r = Math.min(4, bw / 2, h);
                return <path key={k} fill={colors[k]} d={`M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z`} />;
              })}
              {i % every === 0 && (
                <text x={x + bw / 2} y={H - 8} className="axis" textAnchor="middle">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="baseline" />
      </svg>
    </figure>
  );
}

export type CurveMark = { x: number; label: string };

/**
 * A share that builds up over days, as a 2px line with hover points, and
 * dashed markers for the days a rule acts on.
 */
export function CurveLine({ points, title, marks = [], xLabel = (d: number) => `Day ${d}` }: { points: { x: number; y: number }[]; title: string; marks?: CurveMark[]; xLabel?: (x: number) => string }) {
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const xMax = Math.max(1, ...points.map((p) => p.x));
  const yMax = Math.min(1, Math.ceil((Math.max(0.05, ...points.map((p) => p.y)) + 0.02) * 10) / 10);
  const x = (v: number) => PAD.left + (v / xMax) * iw;
  const y = (v: number) => PAD.top + ih - (v / yMax) * ih;
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * yMax);
  const xTicks = Array.from({ length: Math.floor(xMax / 30) + 1 }, (_, i) => i * 30).filter((d) => d % 60 === 0 || xMax <= 120);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(p.x)},${y(p.y)}`).join(" ");
  const step = points.length > 1 ? x(points[1]!.x) - x(points[0]!.x) : iw;
  const last = points[points.length - 1];
  return (
    <figure className="chart">
      <div className="chart-legend" aria-hidden>
        <span className="muted">{title}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} className="axis" textAnchor="end">
              {pct(t)}
            </text>
          </g>
        ))}
        {xTicks.map((d) => (
          <text key={d} x={x(d)} y={H - 8} className="axis" textAnchor="middle">
            {d}
          </text>
        ))}
        {marks.map((m, i) => (
          <g key={m.label}>
            <line x1={x(m.x)} x2={x(m.x)} y1={PAD.top} y2={PAD.top + ih} className="mark-line" />
            <text x={x(m.x) + 6} y={PAD.top + 12 + i * 15} className="axis">
              {m.label}
            </text>
          </g>
        ))}
        <path d={path} className="line" />
        {points.map((p) => (
          <g key={p.x}>
            <title>{`${xLabel(p.x)}: ${pct(p.y)}`}</title>
            <rect x={x(p.x) - step / 2} y={PAD.top} width={step} height={ih} className="hit" />
            <circle cx={x(p.x)} cy={y(p.y)} r={p === last ? 4 : 0} className="point" />
          </g>
        ))}
        {last && (
          <text x={x(last.x) - 8} y={y(last.y) - 10} className="axis strong" textAnchor="end">
            {pct(last.y)}
          </text>
        )}
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="baseline" />
      </svg>
    </figure>
  );
}

export type CaseRange = { weekStart: string; worst: number; base: number; best: number };

/**
 * The weeks so far and the weeks ahead on one axis. So far: bars stacked by series,
 * or a line. Ahead: the base case as a dashed line and the range from the worst case
 * to the best as a hatched band, each case named with its value at the end.
 */
export function ScenarioChart({
  id,
  title,
  kind,
  series = [],
  actual,
  ahead,
  format,
  axisFormat = format,
  labelFormat = axisFormat,
  domain,
  reference,
}: {
  id: string;
  title: string;
  kind: "bars" | "line";
  series?: string[];
  actual: { weekStart: string; values: (number | null)[] }[];
  ahead: CaseRange[];
  format: (v: number) => string;
  axisFormat?: (v: number) => string;
  labelFormat?: (v: number) => string;
  domain?: [number, number];
  reference?: { value: number; label: string };
}) {
  const RIGHT = 92;
  const n = actual.length + ahead.length;
  const iw = W - PAD.left - RIGHT;
  const ih = H - PAD.top - PAD.bottom;
  const slot = iw / Math.max(1, n);
  const cx = (i: number) => PAD.left + i * slot + slot / 2;
  const totals = actual.map((a) => (kind === "bars" ? a.values.reduce<number>((s, v) => s + (v ?? 0), 0) : a.values[0] ?? null));
  const all = [
    ...totals.filter((v): v is number => v !== null),
    ...ahead.flatMap((a) => [a.worst, a.base, a.best]),
    ...(reference ? [reference.value] : []),
  ];
  const [lo, hi] = domain ?? [0, niceMax(Math.max(0, ...all))];
  const y = (v: number) => PAD.top + ih - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + t * (hi - lo));
  const bw = Math.max(3, Math.min(22, slot - 3));
  const date = (s: string) => dateLabel(new Date(`${s}T00:00:00Z`));
  const divider = PAD.left + actual.length * slot;
  const first = actual.length;
  const pts = (key: "worst" | "base" | "best") => ahead.map((a, i) => `${cx(first + i)},${y(a[key])}`);
  const lastActual = [...totals].reverse().findIndex((v) => v !== null);
  const lastIndex = lastActual < 0 ? -1 : totals.length - 1 - lastActual;
  const lead = kind === "line" && lastIndex >= 0 && lastIndex === actual.length - 1 ? [`${cx(lastIndex)},${y(totals[lastIndex]!)}`] : [];
  const band = ahead.length ? `M${pts("best").join(" L")} L${pts("worst").reverse().join(" L")} Z` : "";
  const linePath = (p: string[]) => (p.length ? `M${p.join(" L")}` : "");
  const actualPath = totals
    .map((v, i) => (v === null ? null : `${cx(i)},${y(v)}`))
    .filter(Boolean)
    .map((p, i) => `${i ? "L" : "M"}${p}`)
    .join(" ");

  // Name each case at the end of the band, nudged apart so the labels never overlap.
  const end = ahead.at(-1);
  const labels = end
    ? (["best", "base", "worst"] as const)
        .map((k) => ({ k, value: end[k], y: y(end[k]) + 4 }))
        .sort((a, b) => a.y - b.y)
    : [];
  for (let i = 1; i < labels.length; i++) labels[i]!.y = Math.max(labels[i]!.y, labels[i - 1]!.y + 12);
  const caseName = { best: "Best", base: "Base", worst: "Worst" };

  return (
    <figure className="chart">
      <div className="chart-legend wrap" aria-hidden>
        {kind === "bars" ? (
          series.map((s, i) => (
            <span key={s}>
              <i style={{ background: SERIES[i] }} />
              {s}
            </span>
          ))
        ) : (
          <span>
            <i className="key-solid" />
            {title}
          </span>
        )}
        <span>
          <i className="key-dash" />
          Base case
        </span>
        <span>
          <i className="key-hatch" />
          Worst to best
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: the weeks so far and the next ${ahead.length}, with the best, base and worst case`}>
        <defs>
          <pattern id={`hatch-${id}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" className="hatch-ink" />
          </pattern>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - RIGHT} y1={y(t)} y2={y(t)} className="grid" />
            <text x={PAD.left - 8} y={y(t) + 4} className="axis" textAnchor="end">
              {axisFormat(t)}
            </text>
          </g>
        ))}
        {ahead.length > 0 && (
          <>
            <line x1={divider} x2={divider} y1={PAD.top} y2={PAD.top + ih} className="today" />
            <text x={divider + 6} y={PAD.top + 10} className="axis">
              Next {ahead.length} weeks
            </text>
          </>
        )}
        {kind === "bars" &&
          actual.map((w, i) => {
            const x = cx(i) - bw / 2;
            let base = 0;
            const values = w.values.map((v) => v ?? 0);
            const lastSeg = values.reduce((last, v, k) => (v > 0 ? k : last), -1);
            return (
              <g key={w.weekStart}>
                <title>{`Week of ${date(w.weekStart)}: ${money.format(totals[i] ?? 0)}\n` + series.map((s, k) => `${s} ${money.format(values[k] ?? 0)}`).join("\n")}</title>
                <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={ih} className="hit" />
                {values.map((v, k) => {
                  if (v <= 0) return null;
                  const y0 = y(base);
                  base += v;
                  const y1 = y(base) + (k === lastSeg ? 0 : 2);
                  const h = Math.max(0, y0 - y1);
                  if (k !== lastSeg) return <rect key={k} x={x} y={y1} width={bw} height={h} fill={SERIES[k]} />;
                  const r = Math.min(4, bw / 2, h);
                  return (
                    <path key={k} fill={SERIES[k]} d={`M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z`} />
                  );
                })}
              </g>
            );
          })}
        {kind === "line" && (
          <>
            <path d={actualPath} className="line" />
            {actual.map((w, i) =>
              totals[i] === null ? null : (
                <g key={w.weekStart}>
                  <title>{`Week of ${date(w.weekStart)}: ${format(totals[i]!)}`}</title>
                  <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={ih} className="hit" />
                </g>
              ),
            )}
          </>
        )}
        {reference && (
          <>
            <line x1={PAD.left} x2={W - RIGHT} y1={y(reference.value)} y2={y(reference.value)} className="reference-line" />
            <text x={PAD.left + 4} y={y(reference.value) - 5} className="axis">
              {reference.label} {axisFormat(reference.value)}
            </text>
          </>
        )}
        {band && <path d={band} fill={`url(#hatch-${id})`} className="band" />}
        <path d={linePath(pts("best"))} className="case-edge" />
        <path d={linePath(pts("worst"))} className="case-edge" />
        <path d={linePath([...lead, ...pts("base")])} className="case-base" />
        {ahead.map((a, i) => (
          <g key={a.weekStart}>
            <title>{`Week of ${date(a.weekStart)}, ahead\nBest ${format(a.best)}\nBase ${format(a.base)}\nWorst ${format(a.worst)}`}</title>
            <rect x={PAD.left + (first + i) * slot} y={PAD.top} width={slot} height={ih} className="hit" />
          </g>
        ))}
        {labels.map((l) => (
          <text key={l.k} x={W - RIGHT + 6} y={l.y} className={`axis${l.k === "base" ? " strong" : ""}`}>
            {caseName[l.k]} {labelFormat(l.value)}
          </text>
        ))}
        {[...actual.map((a) => a.weekStart), ...ahead.map((a) => a.weekStart)].map((w, i) =>
          i % 4 === 0 ? (
            <text key={w} x={cx(i)} y={H - 8} className="axis" textAnchor="middle">
              {date(w)}
            </text>
          ) : null,
        )}
        {kind === "bars" && <line x1={PAD.left} x2={W - RIGHT} y1={y(0)} y2={y(0)} className="baseline" />}
      </svg>
    </figure>
  );
}
