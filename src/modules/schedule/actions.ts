"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { dateStr, errorMessage, formObject, reqStr, withFormErrors } from "@/lib/forms";
import { fmtDay } from "@/lib/money";
import type { ActionState } from "@/components/ui/form";
import { clearQueueOrder, moveInQueue, reorderQueue, saveCalendar, shipDateWords, shipDates, useLoadLeadTimes } from "./service";

const uuid = z.string().uuid();

/** Where the schedule shows: its own page, each job, the floor screens. */
function refresh() {
  revalidatePath("/schedule");
  revalidatePath("/shop-floor");
  revalidatePath("/go/jobs");
  revalidatePath("/work-orders/[id]", "page");
}

/** A work center's queue put in a new order by dragging. Called from the page, so it answers with the error instead of throwing. */
export async function reorderQueueAction(centerId: string, opIds: string[]): Promise<{ error?: string }> {
  try {
    const ctx = await requireOrg();
    assertCan(ctx, "production.edit");
    const input = z.object({ centerId: uuid, opIds: z.array(uuid).min(1).max(500) }).parse({ centerId, opIds });
    const db = await getDb();
    await db.transaction((tx) => reorderQueue(tx, ctx, input.centerId, input.opIds));
    refresh();
    return {};
  } catch (e) {
    return { error: e instanceof z.ZodError ? "That queue could not be read. Reload the page and try again." : errorMessage(e) };
  }
}

export async function moveInQueueAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "production.edit");
    const input = z.object({ opId: uuid, to: z.enum(["top", "up", "down"]) }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => moveInQueue(tx, ctx, input.opId, input.to));
    refresh();
    return undefined;
  });
}

export async function clearQueueOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "production.edit");
    const input = z.object({ centerId: uuid }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => clearQueueOrder(tx, ctx, input.centerId));
    refresh();
    return undefined;
  });
}

/** "When could it ship?": a part and a quantity, answered from the load today. Nothing is saved. */
export async function askShipDateAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    const input = z.object({ itemId: reqStr, qty: z.coerce.number().positive("Type a quantity") }).parse(formObject(formData));
    const db = await getDb();
    const d = await shipDates(db, ctx.orgId, [{ key: "ask", label: "", qty: input.qty, itemId: input.itemId }]);
    const line = d.lines[0];
    if (!line) return { error: "That part has nothing to make or ship: it is a service, or it has no routing yet." };
    return { ok: `${fmtDay(line.shipOn)}, ${line.days === 0 ? "today" : line.days === 1 ? "1 day from today" : `${line.days} days from today`}. ${shipDateWords(line)}` };
  });
}

export async function saveWorkingDaysAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const days = formData.getAll("days").map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    const db = await getDb();
    await db.transaction((tx) => saveCalendar(tx, ctx, { days }));
    refresh();
    revalidatePath("/settings");
    return { ok: "Saved. The schedule now counts these days." };
  });
}

export async function addDayOffAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ day: dateStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => saveCalendar(tx, ctx, { addClosed: input.day }));
    refresh();
    revalidatePath("/settings");
    return undefined;
  });
}

export async function removeDayOffAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const day = dateStr.parse(String(formData.get("day") ?? ""));
  const db = await getDb();
  await db.transaction((tx) => saveCalendar(tx, ctx, { removeClosed: day }));
  refresh();
  revalidatePath("/settings");
}

/** On a quote: the lead times the load today allows, put on its lines. */
export async function quoteLeadTimesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ id: uuid }).parse(formObject(formData));
    const db = await getDb();
    const changed = await db.transaction((tx) => useLoadLeadTimes(tx, ctx, input.id));
    revalidatePath(`/quotes/${input.id}`);
    return { ok: changed ? `Lead time changed on ${changed} ${changed === 1 ? "line" : "lines"}.` : "The lead times already match the load." };
  });
}
