import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { getSession } from "@/lib/auth";
import { recordSends } from "@/lib/hub/value";
import { followUpCsv, followUpsDue, pickCards, writeFollowUp, type FollowUpEmail } from "@/lib/marketing/follow-up";

/**
 * Today's follow-up emails as CSV for the email tool: Shopify customer id,
 * send or hold back, and the note itself with the first name left for the
 * tool to fill. No names or emails.
 */
export async function GET() {
  const session = await getSession();
  if (!session) return new NextResponse("Sign in first", { status: 401 });
  const { settings, due } = await followUpsDue(session.brandId);
  const cards = await pickCards(session.brandId, due.flatMap((d) => d.picks));
  const brand = session.brandName.replace(/\s*\(.*\)\s*$/, "");
  const emails = new Map<string, FollowUpEmail>();
  for (const d of due) {
    if (d.heldBack) continue;
    const picks = d.picks.map((h) => cards.get(h)).filter((c) => !!c);
    emails.set(d.ref, writeFollowUp(settings, brand, { style: d.style ?? "last order", days: d.days, message: d.message, look: d.look, size: d.size, basis: d.basis, buyers: d.buyers }, picks));
  }
  await audit({ brandId: session.brandId, actor: session.userId, action: "marketing.follow_up.downloaded", details: { customers: due.length } });
  // The download is the send: who was written to and who was held back, so the difference can be measured.
  await recordSends(session.brandId, "second_order", due.map((d) => ({ ref: d.ref, heldBack: d.heldBack })));
  return new NextResponse(followUpCsv(due, emails), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="operator-follow-up-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
