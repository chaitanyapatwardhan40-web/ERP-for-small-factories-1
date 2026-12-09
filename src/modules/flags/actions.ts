"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { dismissFlag } from "./service";

/** "Not now": the flag is hidden for two weeks, and comes back then if it still holds. */
export async function dismissFlagAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "flags.dismiss");
  const db = await getDb();
  await dismissFlag(db, ctx, String(formData.get("key") ?? ""));
  revalidatePath("/");
}
