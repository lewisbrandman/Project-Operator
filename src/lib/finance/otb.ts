/** Open-to-buy from the run rate: what can still be bought, at cost, without overstocking. */

export type FinancePolicy = {
  /** Stock to hold at the end of the horizon, in weeks of sales. */
  targetCoverWeeks: number;
  /** How far ahead open-to-buy looks. */
  horizonWeeks: number;
};
export const DEFAULT_FINANCE_POLICY: FinancePolicy = { targetCoverWeeks: 12, horizonWeeks: 12 };

export type OtbInput = {
  category: string;
  /** Cost of goods sold a week, from the last four weeks. */
  weeklyCogs: number;
  stockCost: number;
  /** Open purchase orders due inside the horizon, at cost. */
  onOrderCost: number;
};

export type OtbRow = OtbInput & { plannedCogs: number; targetClosing: number; openToBuy: number; overBy: number; coverWeeks: number | null };

/**
 * Closing stock = stock now + on order − what will sell. Open-to-buy is the gap
 * between that and the stock wanted at the end of the horizon. A negative gap
 * is shown as over-bought.
 */
export function openToBuy(rows: OtbInput[], policy: FinancePolicy): OtbRow[] {
  return rows.map((r) => {
    const plannedCogs = r.weeklyCogs * policy.horizonWeeks;
    const targetClosing = r.weeklyCogs * policy.targetCoverWeeks;
    const projectedClosing = r.stockCost + r.onOrderCost - plannedCogs;
    const gap = targetClosing - projectedClosing;
    return {
      ...r,
      plannedCogs: Math.round(plannedCogs),
      targetClosing: Math.round(targetClosing),
      openToBuy: Math.max(0, Math.round(gap)),
      overBy: Math.max(0, Math.round(-gap)),
      coverWeeks: r.weeklyCogs > 0 ? (r.stockCost + r.onOrderCost) / r.weeklyCogs : null,
    };
  });
}
