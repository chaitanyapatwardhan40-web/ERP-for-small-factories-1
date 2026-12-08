"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { formObject, optStr, withFormErrors } from "@/lib/forms";
import { audit } from "@/lib/audit";
import type { ActionState } from "@/components/ui/form";

/** Save how our accounts are named in the accountant's software, and which software it is. */
export async function saveAccountantMapAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "books.edit");
    const raw = formObject(formData);
    const head = z.object({ format: z.enum(["qbo", "xero"]).optional(), xeroTaxRate: optStr }).parse(raw);
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!k.startsWith("map.") || typeof v !== "string") continue;
      const id = k.slice(4);
      if (/^[0-9a-f-]{36}$/i.test(id) && v.trim()) map[id] = v.trim().slice(0, 100);
    }
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, accountantExport: { ...org.settings.accountantExport, format: head.format ?? org.settings.accountantExport?.format ?? "qbo", xeroTaxRate: head.xeroTaxRate, map } }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "books.export_map", entityType: "org", data: { accounts: Object.keys(map).length } });
    revalidatePath("/books/accountant");
    return { ok: `Saved: ${Object.keys(map).length} accounts named.` };
  });
}
