import { daysBetween, isLate, type PoStatus } from "@/lib/suppliers/logic";

export { countryName } from "@/lib/countries";

export function onTimeDot(rate: number) {
  return rate >= 0.9 ? "good" : rate >= 0.75 ? "warn" : "bad";
}

/** "Jan 5 · in 9 d", "6 days late", "Landed Mar 3". */
export function dueText(po: { status: PoStatus; expectedAt: Date | null; receivedAt: Date | null }, today: Date): { text: string; cls: string } {
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (po.status === "received" && po.receivedAt) {
    const late = po.expectedAt ? daysBetween(po.expectedAt, po.receivedAt) : 0;
    return { text: `Landed ${fmt(po.receivedAt)}${late > 3 ? `, ${late} d late` : ""}`, cls: late > 3 ? "late" : "muted" };
  }
  if (!po.expectedAt) return { text: "No date", cls: "muted" };
  if (isLate(po, today)) {
    const d = daysBetween(po.expectedAt, today);
    return { text: `${d} ${d === 1 ? "day" : "days"} late`, cls: "late" };
  }
  const d = daysBetween(today, po.expectedAt);
  return { text: d === 0 ? "Today" : `${fmt(po.expectedAt)} · in ${d} d`, cls: d <= 14 ? "soon-text" : "" };
}

/** "acme.com" from "https://www.acme.com/en/". */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
