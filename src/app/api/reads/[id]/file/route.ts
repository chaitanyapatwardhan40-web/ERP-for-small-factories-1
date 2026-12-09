import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { isUuid } from "@/lib/ids";
import { readFile } from "@/modules/documents/storage";
import { loadRead } from "@/modules/reading/service";

export const dynamic = "force-dynamic";

/** The document a reading came from, shown beside it on the page. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session?.org) return new Response("Unauthorized", { status: 401 });
  if (!isUuid(id)) return new Response("Not found", { status: 404 });
  const db = await getDb();
  const read = await loadRead(db, session.org.id, id);
  if (!read) return new Response("Not found", { status: 404 });
  const file = await readFile(read.storageKey);
  if (file.redirect) return Response.redirect(file.redirect, 302);
  return new Response(new Uint8Array(file.data!), {
    headers: {
      "Content-Type": read.mime,
      "Content-Disposition": `inline; filename="${encodeURIComponent(read.filename)}"`,
      "Cache-Control": "private, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
