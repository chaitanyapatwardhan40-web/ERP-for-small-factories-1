import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { fenced } from "@/lib/db/fence";
import { attachments } from "@/lib/db/schema";
import { parsePaperworkToken } from "@/modules/messages/service";
import { shipmentPaperwork } from "@/modules/trace/service";
import { readFile } from "@/modules/documents/storage";

export const dynamic = "force-dynamic";

/**
 * A cert opened from a shipment's paperwork link, with no sign-in. The link
 * opens only the certs behind that shipment: the mill certs of the heats in
 * it and the certs from its outside vendors. Any other file is not found.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const paper = parsePaperworkToken(token);
  if (!paper || !/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const db = await getDb();
  // An outsider's request: the company's rows are read under the fence.
  const row = await fenced(db, paper.orgId, async (tx) => {
    const records = await shipmentPaperwork(tx, paper.orgId, paper.shipmentId, { people: false });
    if (!records || ![...records.mill, ...records.vendor].some((f) => f.id === id)) return null;
    const [a] = await tx.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.orgId, paper.orgId)));
    return a ?? null;
  });
  if (!row) return new Response("Not found", { status: 404 });
  const file = await readFile(row.storageKey);
  if (file.redirect) return Response.redirect(file.redirect, 302);
  return new Response(new Uint8Array(file.data!), {
    headers: { "Content-Type": row.mime, "Content-Disposition": `inline; filename="${encodeURIComponent(row.filename)}"`, "Cache-Control": "private, max-age=0", "X-Robots-Tag": "noindex" },
  });
}
