"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { formObject, optNum, optStr, reqStr, withFormErrors, dateStr } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { recordDailySale, voidDailySale } from "./service";

/** The day's sales form posts one quantity field per menu item: qty[<itemId>]. */
export async function recordDailySaleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "retail.edit");
    const head = z.object({ saleDate: dateStr, cash: optNum, card: optNum, other: optNum, taxRatePct: optNum, notes: optStr, locationId: optStr }).parse(formObject(formData));
    const lines: { itemId: string; qty: number }[] = [];
    for (const [k, v] of formData.entries()) {
      const m = k.match(/^qty\[([0-9a-f-]{36})\]$/);
      const qty = Number(v);
      if (m && qty > 0) lines.push({ itemId: m[1], qty });
    }
    const db = await getDb();
    const sale = await db.transaction((tx) => recordDailySale(tx, ctx, { ...head, lines }));
    redirect(`/sales/${sale.id}?assistant=${encodeURIComponent(`${sale.number} posted.`)}`);
  });
}

export async function voidDailySaleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "books.edit");
    const input = z.object({ id: reqStr, reason: reqStr }).parse(formObject(formData));
    const db = await getDb();
    const sale = await db.transaction((tx) => voidDailySale(tx, ctx, input.id, input.reason));
    redirect(`/sales/${sale.id}?assistant=${encodeURIComponent(`${sale.number} voided.`)}`);
  });
}
