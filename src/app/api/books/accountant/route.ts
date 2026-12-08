import { getDb } from "@/lib/db";
import { can, requireOrg } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { accountantExport, type AccountantFormat } from "@/modules/books/accountant";

export const dynamic = "force-dynamic";

/** The journal for a period in the accountant's format: /api/books/accountant?from=2026-11-01&to=2026-11-30&format=qbo */
export async function GET(req: Request) {
  const ctx = await requireOrg();
  if (!can(ctx.role, "books.view")) return new Response("Your role cannot download the books.", { status: 403 });
  const url = new URL(req.url);
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const format = (url.searchParams.get("format") ?? "qbo") as AccountantFormat;
  const detail = url.searchParams.get("detail") === "1";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return new Response("Give a from and to date, YYYY-MM-DD.", { status: 400 });
  if (!["qbo", "xero", "csv"].includes(format)) return new Response("Format is qbo, xero or csv.", { status: 400 });
  const db = await getDb();
  const out = await accountantExport(db, ctx.orgId, { from, to, format, detail });
  await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "books.export", entityType: "journal", data: { from, to, format, detail, lines: out.lines } });
  return new Response(out.body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${out.filename}"`, "cache-control": "no-store" },
  });
}
