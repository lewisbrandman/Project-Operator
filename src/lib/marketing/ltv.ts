/**
 * Customer lifetime value from orders alone.
 *
 * The modified BG/NBD (Batislam, Denizel & Filiztekin 2007, after Fader,
 * Hardie & Lee 2005) estimates, for each customer, the chance they are still
 * buying and how many orders they will place. Unlike plain BG/NBD it lets a
 * customer drop out after their first order, so a one-time buyer who has been
 * silent for months is not counted as active. Gamma-Gamma (Fader, Hardie &
 * Lee 2005) estimates what each order will be worth. Both need only recency,
 * frequency and net spend, which Shopify orders hold. Time is in weeks.
 */

export type Rfm = {
  /** Repeat order days: order days after the first. */
  x: number;
  /** Weeks from the first order day to the last. */
  tx: number;
  /** Weeks from the first order day to the end of the data. */
  T: number;
  /** Mean net value of the repeat order days, or null with none. */
  repeatMean: number | null;
};

export type BgNbd = { r: number; alpha: number; a: number; b: number };
export type GammaGamma = { p: number; q: number; gamma: number };

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Γ(x), Lanczos approximation. */
export function lnGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lnGamma(1 - x);
  const z = x - 1;
  let sum = LANCZOS[0]!;
  for (let i = 1; i < LANCZOS.length; i++) sum += LANCZOS[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

/** Gauss's hypergeometric ₂F₁(a, b; c; z) for 0 ≤ z < 1, by its series. */
export function hyp2f1(a: number, b: number, c: number, z: number): number {
  let term = 1;
  let sum = 1;
  for (let k = 0; k < 5000; k++) {
    term *= ((a + k) * (b + k) * z) / ((c + k) * (k + 1));
    sum += term;
    if (Math.abs(term) < 1e-12 * Math.abs(sum)) break;
  }
  return sum;
}

function logSumExp(a: number, b: number) {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

/** Minimises f from x0 with the Nelder–Mead simplex. */
export function nelderMead(f: (x: number[]) => number, x0: number[], options: { maxIter?: number; step?: number; tol?: number } = {}) {
  const n = x0.length;
  const maxIter = options.maxIter ?? 4000;
  const step = options.step ?? 0.5;
  const tol = options.tol ?? 1e-10;
  let simplex = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step : v)))].map((x) => ({ x, fx: f(x) }));
  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((p, q) => p.fx - q.fx);
    const best = simplex[0]!;
    const worst = simplex[n]!;
    if (Math.abs(worst.fx - best.fx) <= tol * (Math.abs(best.fx) + tol)) break;
    const centroid = x0.map((_, j) => simplex.slice(0, n).reduce((s, p) => s + p.x[j]!, 0) / n);
    const at = (t: number) => centroid.map((c, j) => c + t * (worst.x[j]! - c));
    const reflected = at(-1);
    const fr = f(reflected);
    if (fr < best.fx) {
      const expanded = at(-2);
      const fe = f(expanded);
      simplex[n] = fe < fr ? { x: expanded, fx: fe } : { x: reflected, fx: fr };
    } else if (fr < simplex[n - 1]!.fx) {
      simplex[n] = { x: reflected, fx: fr };
    } else {
      const contracted = fr < worst.fx ? at(-0.5) : at(0.5);
      const fc = f(contracted);
      if (fc < Math.min(fr, worst.fx)) simplex[n] = { x: contracted, fx: fc };
      else simplex = simplex.map((p, i) => (i === 0 ? p : { x: p.x.map((v, j) => best.x[j]! + 0.5 * (v - best.x[j]!)), fx: 0 })).map((p, i) => (i === 0 ? p : { x: p.x, fx: f(p.x) }));
    }
  }
  simplex.sort((p, q) => p.fx - q.fx);
  return simplex[0]!;
}

/** One customer's modified BG/NBD log-likelihood: alive through T, or gone after their last order. */
export function bgnbdLogLik({ r, alpha, a, b }: BgNbd, { x, tx, T }: Pick<Rfm, "x" | "tx" | "T">) {
  const a1 = lnGamma(r + x) - lnGamma(r) + r * Math.log(alpha);
  const a2 = lnGamma(a + b) + lnGamma(b + x + 1) - lnGamma(b) - lnGamma(a + b + x + 1);
  const a3 = -(r + x) * Math.log(alpha + T);
  const a4 = Math.log(a) - Math.log(b + x) - (r + x) * Math.log(alpha + tx);
  return a1 + a2 + logSumExp(a3, a4);
}

const fromLogs = (v: number[]) => v.map((x) => Math.exp(Math.max(-12, Math.min(12, x))));

/**
 * Fits the modified BG/NBD by maximum likelihood. A light penalty on the
 * parameters' logs keeps them finite on thin data and fades as data grows.
 */
export function fitBgNbd(data: Pick<Rfm, "x" | "tx" | "T">[], penalty = 0.05): BgNbd {
  // Customers with the same history add the same term, so count each history once.
  const groups = new Map<string, { x: number; tx: number; T: number; n: number }>();
  for (const d of data) {
    const k = `${d.x}|${d.tx.toFixed(3)}|${d.T.toFixed(3)}`;
    const g = groups.get(k);
    if (g) g.n += 1;
    else groups.set(k, { x: d.x, tx: d.tx, T: d.T, n: 1 });
  }
  const rows = [...groups.values()];
  const f = (logs: number[]) => {
    const [r, alpha, a, b] = fromLogs(logs) as [number, number, number, number];
    let ll = 0;
    for (const d of rows) ll += d.n * bgnbdLogLik({ r, alpha, a, b }, d);
    return (-ll + penalty * logs.reduce((s, v) => s + v * v, 0)) / data.length;
  };
  const meanT = data.reduce((s, d) => s + d.T, 0) / Math.max(1, data.length);
  let best = nelderMead(f, [0, Math.log(Math.max(1, meanT)), 0, 0]);
  // A second start from the first answer settles Nelder–Mead's occasional early stop.
  best = nelderMead(f, best.x, { step: 0.2 });
  const [r, alpha, a, b] = fromLogs(best.x) as [number, number, number, number];
  return { r, alpha, a, b };
}

/** The chance a customer is still buying. It falls the longer they are silent, one-time buyers included. */
export function pAlive({ r, alpha, a, b }: BgNbd, { x, tx, T }: Pick<Rfm, "x" | "tx" | "T">) {
  return 1 / (1 + (a / (b + x)) * Math.pow((alpha + T) / (alpha + tx), r + x));
}

/** Expected order days in the next t weeks. */
export function expectedOrders({ r, alpha, a, b }: BgNbd, { x, tx, T }: Pick<Rfm, "x" | "tx" | "T">, t: number) {
  const hyp = hyp2f1(r + x, b + x + 1, a + b + x, t / (alpha + T + t));
  const first = (a + b + x) / (a - 1);
  const second = 1 - Math.pow((alpha + T) / (alpha + T + t), r + x) * hyp;
  const value = (first * second) / (1 + (a / (b + x)) * Math.pow((alpha + T) / (alpha + tx), r + x));
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/** One repeat buyer's Gamma-Gamma log-likelihood. */
export function gammaGammaLogLik({ p, q, gamma }: GammaGamma, x: number, m: number) {
  return (
    lnGamma(p * x + q) - lnGamma(p * x) - lnGamma(q) + q * Math.log(gamma) + (p * x - 1) * Math.log(m) + p * x * Math.log(x) - (p * x + q) * Math.log(gamma + x * m)
  );
}

/** Fits Gamma-Gamma on repeat buyers with a positive mean order; null with fewer than 20 of them. */
export function fitGammaGamma(data: Rfm[]): GammaGamma | null {
  const buyers = data.filter((d) => d.x > 0 && d.repeatMean !== null && d.repeatMean > 0);
  if (buyers.length < 20) return null;
  const mean = buyers.reduce((s, d) => s + d.repeatMean!, 0) / buyers.length;
  const f = (logs: number[]) => {
    const [p, q, gamma] = fromLogs(logs) as [number, number, number];
    let ll = 0;
    for (const d of buyers) ll += gammaGammaLogLik({ p, q, gamma }, d.x, d.repeatMean!);
    return -ll / buyers.length;
  };
  let best = nelderMead(f, [Math.log(5), Math.log(5), Math.log(mean * 4)]);
  best = nelderMead(f, best.x, { step: 0.2 });
  const [p, q, gamma] = fromLogs(best.x) as [number, number, number];
  return q > 1 ? { p, q, gamma } : null;
}

/** Expected value of a customer's future orders: their own repeat orders, shrunk toward everyone's. */
export function expectedSpend(gg: GammaGamma | null, d: Rfm, fallback: number) {
  if (!gg) return d.repeatMean ?? fallback;
  const { p, q, gamma } = gg;
  if (d.x === 0 || d.repeatMean === null || d.repeatMean <= 0) return (p * gamma) / (q - 1);
  return ((gamma + d.repeatMean * d.x) * p) / (p * d.x + q - 1);
}

/**
 * Gamma-Gamma assumes a customer's order value does not depend on how often
 * they buy. The correlation between the two among repeat buyers says whether
 * that holds: near zero is fine; much above 0.3 and the spend forecast leans.
 */
export function spendFrequencyCorrelation(data: Rfm[]) {
  const rows = data.filter((d) => d.x > 0 && d.repeatMean !== null);
  if (rows.length < 3) return null;
  const mx = rows.reduce((s, d) => s + d.x, 0) / rows.length;
  const my = rows.reduce((s, d) => s + d.repeatMean!, 0) / rows.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const d of rows) {
    sxy += (d.x - mx) * (d.repeatMean! - my);
    sxx += (d.x - mx) ** 2;
    syy += (d.repeatMean! - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

export type OrderDay = { day: Date; amount: number };

const WEEK = 7 * 86_400_000;

/** Recency, frequency and spend from one customer's order days, as of a date. */
export function rfmFrom(days: OrderDay[], asOf: Date): Rfm {
  const sorted = [...days].sort((p, q) => p.day.getTime() - q.day.getTime());
  const first = sorted[0]!.day.getTime();
  const last = sorted[sorted.length - 1]!.day.getTime();
  const repeats = sorted.slice(1);
  return {
    x: repeats.length,
    tx: (last - first) / WEEK,
    T: Math.max((asOf.getTime() - first) / WEEK, (last - first) / WEEK),
    repeatMean: repeats.length ? repeats.reduce((s, d) => s + d.amount, 0) / repeats.length : null,
  };
}
