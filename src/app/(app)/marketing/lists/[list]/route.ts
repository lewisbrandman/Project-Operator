import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { getSession } from "@/lib/auth";
import { type ListId, LISTS } from "@/lib/marketing/customers";
import { listCsv, listMembers } from "@/lib/marketing/queries";
import { recordSends } from "@/lib/hub/value";

/**
 * A list as CSV: Shopify customer id, whether to send (or protect) or hold
 * back, what to say, and the scores behind it. No names or emails; the email
 * tool matches on the id.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ list: string }> }) {
  const session = await getSession();
  if (!session) return new NextResponse("Sign in first", { status: 401 });
  const { list } = await params;
  if (!(list in LISTS)) return new NextResponse("No such list", { status: 404 });
  const members = await listMembers(session.brandId, list as ListId);
  await audit({ brandId: session.brandId, actor: session.userId, action: "marketing.list.downloaded", subject: list, details: { customers: members.length } });
  // The download is the send: who was messaged and who was held back, so the difference can be measured.
  await recordSends(session.brandId, list, members.map((m) => ({ ref: m.ref, heldBack: m.holdout })));
  return new NextResponse(listCsv(list as ListId, members), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="operator-${list.replace(/_/g, "-")}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
