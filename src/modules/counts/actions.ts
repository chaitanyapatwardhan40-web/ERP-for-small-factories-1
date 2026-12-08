"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { formLines, formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import { fmtMoney } from "@/lib/money";
import type { ActionState } from "@/components/ui/form";
import { cancelCount, createCountSession, enterCount, postCount, requestRecount, type NewCount } from "./service";

/** Start a count sheet: one place, one class, or what is due. */
export async function createCountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const input = z.object({ kind: z.enum(["location", "class", "due"]), locationId: optStr, abcClass: z.enum(["A", "B", "C"]).optional(), blind: optStr, notes: optStr }).parse(formObject(formData));
    let what: NewCount;
    if (input.kind === "location") {
      if (!input.locationId) return { error: "Pick the place to count." };
      what = { kind: "location", locationId: input.locationId };
    } else if (input.kind === "class") what = { kind: "class", abcClass: input.abcClass ?? "A" };
    else what = { kind: "due" };
    const db = await getDb();
    const s = await db.transaction((tx) => createCountSession(tx, ctx, { ...what, blind: !!input.blind, notes: input.notes ?? null }));
    revalidatePath("/inventory/counts");
    redirect(`/inventory/counts/${s.id}`);
  });
}

/** Counts from a paper sheet, typed in the office. Blank lines stay uncounted. */
export async function enterCountsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const sessionId = reqStr.parse(formData.get("sessionId"));
    const lines = formLines(formData)
      .filter((l) => l.lineId && l.qty !== undefined)
      .map((l) => ({ lineId: l.lineId as string, qty: Number(l.qty) }));
    if (!lines.length) return { error: "Type at least one count." };
    if (lines.some((l) => !(l.qty >= 0))) return { error: "A count is a number, zero or more." };
    const db = await getDb();
    await db.transaction(async (tx) => {
      for (const l of lines) await enterCount(tx, ctx, { lineId: l.lineId, countedQty: l.qty });
    });
    revalidatePath(`/inventory/counts/${sessionId}`);
    return { ok: `${lines.length} count${lines.length > 1 ? "s" : ""} saved.` };
  });
}

/** Send the ticked lines back to be counted again. */
export async function recountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const sessionId = reqStr.parse(formData.get("sessionId"));
    const lineIds = formData.getAll("recount").map(String).filter(Boolean);
    if (!lineIds.length) return { error: "Tick the lines to count again." };
    const db = await getDb();
    await db.transaction((tx) => requestRecount(tx, ctx, sessionId, lineIds));
    revalidatePath(`/inventory/counts/${sessionId}`);
    return { ok: `${lineIds.length} line${lineIds.length > 1 ? "s" : ""} sent back to count again.` };
  });
}

/** Post the differences as adjustments. */
export async function postCountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.post_counts");
    const sessionId = reqStr.parse(formData.get("sessionId"));
    const db = await getDb();
    const r = await db.transaction((tx) => postCount(tx, ctx, sessionId));
    revalidatePath(`/inventory/counts/${sessionId}`);
    revalidatePath("/inventory");
    const moved = [r.up ? `${fmtMoney(r.up)} found` : "", r.down ? `${fmtMoney(Math.abs(r.down))} missing` : ""].filter(Boolean).join(", ");
    return { ok: `Posted ${r.lines} line${r.lines > 1 ? "s" : ""}${moved ? `: ${moved}` : ": no differences"}.` };
  });
}

export async function cancelCountAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "inventory.edit");
  const sessionId = String(formData.get("sessionId") ?? "");
  const db = await getDb();
  await db.transaction((tx) => cancelCount(tx, ctx, sessionId));
  revalidatePath("/inventory/counts");
  redirect("/inventory/counts");
}
