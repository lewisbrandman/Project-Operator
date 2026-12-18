/** Pure supplier and purchase-order rules, kept free of I/O for tests. */

export type PoStatus = "draft" | "placed" | "in_production" | "shipped" | "received" | "cancelled";
export const OPEN_STATUSES: PoStatus[] = ["placed", "in_production", "shipped"];
export const NEXT_STATUS: Partial<Record<PoStatus, PoStatus>> = {
  draft: "placed",
  placed: "in_production",
  in_production: "shipped",
  shipped: "received",
};
export const STATUS_TEXT: Record<PoStatus, string> = {
  draft: "Draft",
  placed: "Placed",
  in_production: "In production",
  shipped: "Shipped",
  received: "Received",
  cancelled: "Cancelled",
};

const DAY = 86_400_000;
const day = (d: Date | string) => {
  const x = new Date(d);
  return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
};
export const daysBetween = (a: Date | string, b: Date | string) => Math.round((day(b) - day(a)) / DAY);

/** A received order is on time if it landed no more than `graceDays` after it was due. */
export function onTimeRate(pos: { expectedAt: Date | null; receivedAt: Date | null }[], graceDays = 3): number | null {
  const done = pos.filter((p) => p.expectedAt && p.receivedAt);
  if (!done.length) return null;
  return done.filter((p) => daysBetween(p.expectedAt!, p.receivedAt!) <= graceDays).length / done.length;
}

/** Open and past its due date. */
export function isLate(po: { status: PoStatus; expectedAt: Date | null }, today: Date) {
  return OPEN_STATUSES.includes(po.status) && !!po.expectedAt && daysBetween(po.expectedAt, today) > 0;
}

export type Payment = { poId: string; number: string; supplier: string; kind: "deposit" | "balance"; due: Date; amount: number };

/**
 * When the money goes out: the deposit when the order is placed, the balance a
 * set number of days after it ships (or after it is due to leave the factory).
 */
export function paymentsFor(
  po: { id: string; number: string; status: PoStatus; placedAt: Date | null; exFactoryDate: Date | null; shippedAt: Date | null; expectedAt: Date | null; value: number },
  supplier: { name: string; depositPct: number; balanceDays: number },
): Payment[] {
  if (po.status === "cancelled" || po.value <= 0) return [];
  const deposit = Math.round(po.value * (supplier.depositPct / 100) * 100) / 100;
  const out: Payment[] = [];
  if (deposit > 0 && po.placedAt) out.push({ poId: po.id, number: po.number, supplier: supplier.name, kind: "deposit", due: po.placedAt, amount: deposit });
  const leaves = po.shippedAt ?? po.exFactoryDate ?? (po.expectedAt ? new Date(po.expectedAt.getTime() - 21 * DAY) : null);
  if (leaves) {
    out.push({
      poId: po.id,
      number: po.number,
      supplier: supplier.name,
      kind: "balance",
      due: new Date(leaves.getTime() + supplier.balanceDays * DAY),
      amount: Math.round((po.value - deposit) * 100) / 100,
    });
  }
  return out;
}

/** A purchase-order number: PO-<year>-<sequence>, e.g. PO-26-0042. */
export function poNumber(year: number, sequence: number) {
  return `PO-${String(year).slice(-2)}-${String(sequence).padStart(4, "0")}`;
}
