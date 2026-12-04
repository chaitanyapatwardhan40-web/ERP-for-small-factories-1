import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { requireOrg, can } from "@/lib/tenancy";
import { exportEverything } from "@/modules/platform/export";

export const dynamic = "force-dynamic";

/** Everything the company holds, as a zip. Owners only; every download is logged. */
export async function GET() {
  const ctx = await requireOrg();
  if (!can(ctx.role, "settings.edit")) return new Response("Only an owner can export everything.", { status: 403 });
  const db = await getDb();
  const [org] = await db.select({ name: orgs.name, slug: orgs.slug }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const { zip } = await exportEverything(db, ctx, org?.name ?? "company");
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(new Uint8Array(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="kitwise-${org?.slug ?? "export"}-${stamp}.zip"`,
      "cache-control": "no-store",
    },
  });
}
