"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { bool, formLines, formObject, optDate, optNum, optStr, pickAddress, reqStr, withFormErrors, dateStr } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import {
  addOrderLine,
  cancelOrder,
  cancelOrderLine,
  changeOrderLine,
  confirmOrder,
  createOrder,
  createQuote,
  deleteOrder,
  deleteQuote,
  promiseOrder,
  setQuoteStatus,
  updateDraftOrder,
  updateOrderHeader,
  updateQuote,
  type OrderLineInput,
  type QuoteLineInput,
} from "./service";
import { winQuote } from "./win";
import type { Estimate } from "@/lib/estimate";
import { attachSampleDrawing, attachStored, quoteLineOf, storeUpload, type StoredUpload } from "@/modules/documents/attach";

const quoteLine = z.object({
  id: optStr,
  /** The row's place in the form, to find the drawing chosen on it. */
  row: optStr,
  itemId: optStr,
  description: reqStr,
  qty: z.coerce.number().positive(),
  unitPrice: optNum,
  materialCost: optNum,
  laborCost: optNum,
  outsideCost: optNum,
  overheadCost: optNum,
  marginPct: optNum,
  leadTimeDays: optNum,
  discountPct: optNum,
  notes: optStr,
  partNo: optStr,
  revision: optStr,
  /** JSON from the form's estimate panel and its other quantities. */
  estimate: optStr,
  breaks: optStr,
});

const quoteHead = z.object({ id: optStr, leadId: optStr, customerId: reqStr, quoteDate: dateStr, validUntil: optDate, customerRfq: optStr, contactName: optStr, terms: optStr, discountPct: optNum, notes: optStr });

function json<T>(s: string | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

type FormLine = z.infer<typeof quoteLine>;

function toQuoteLines(lines: FormLine[]): QuoteLineInput[] {
  return lines.map((l) => {
    const breaks = json<{ qty: unknown; unitPrice?: unknown }[]>(l.breaks);
    return {
      ...l,
      itemId: l.itemId || null,
      estimate: json<Estimate>(l.estimate),
      breaks: Array.isArray(breaks) ? breaks.map((b) => ({ qty: Number(b?.qty), unitPrice: b?.unitPrice == null || b.unitPrice === "" ? null : Number(b.unitPrice) })).filter((b) => b.qty > 0) : [],
    };
  });
}

/** Drawings chosen on the form's lines, stored before the quote is saved: the row they were chosen on → the stored file. */
async function storeLineDrawings(orgId: string, formData: FormData, lines: FormLine[]) {
  const out = new Map<number, StoredUpload>();
  for (const [k, l] of lines.entries()) {
    const file = formData.get(`lines[${l.row ?? k}][drawing]`);
    if (file instanceof File && file.size > 0) out.set(k, await storeUpload(orgId, file));
  }
  return out;
}

async function saveQuote(formData: FormData, quoteId: string | null) {
  const ctx = await requireOrg();
  assertCan(ctx, "sales.edit");
  const head = quoteHead.parse(formObject(formData));
  const lines = z.array(quoteLine).min(1, "Add at least one line").parse(formLines(formData));
  const files = await storeLineDrawings(ctx.orgId, formData, lines);
  const db = await getDb();
  return db.transaction(async (tx) => {
    let id = quoteId;
    let saved;
    if (id) saved = await updateQuote(tx, ctx, id, { ...head, lines: toQuoteLines(lines) });
    else {
      const q = await createQuote(tx, ctx, { ...head, lines: toQuoteLines(lines) });
      id = q.id;
      saved = q.lines;
    }
    for (const [k, f] of files) if (saved[k]) await attachStored(tx, ctx, "quote-line", saved[k].id, f, { kind: "drawing", revision: saved[k].revision ?? "A" });
    return id;
  });
}

export async function createQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const id = await saveQuote(formData, null);
    redirect(`/quotes/${id}`);
  });
}

export async function updateQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const id = String(formData.get("id") ?? "");
    if (!id) throw new Error("Missing quote id");
    await saveQuote(formData, id);
    redirect(`/quotes/${id}`);
  });
}

/** A drawing for one line of a quote, from the quote's page. */
export async function lineDrawingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ lineId: reqStr, revision: optStr, sample: optStr }).parse(formObject(formData));
    const db = await getDb();
    const line = await quoteLineOf(db, ctx.orgId, input.lineId);
    if (input.sample) {
      await attachSampleDrawing(db, ctx, line);
    } else {
      const file = formData.get("file");
      if (!(file instanceof File) || file.size === 0) return { error: "Choose the drawing first." };
      const stored = await storeUpload(ctx.orgId, file);
      await attachStored(db, ctx, "quote-line", line.id, stored, { kind: "drawing", revision: input.revision || line.revision || "A" });
    }
    revalidatePath(`/quotes/${line.quoteId}`);
    return { ok: "Drawing attached." };
  });
}

export async function quoteStatusAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "sales.edit");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "") as "sent" | "lost" | "expired" | "draft";
  const reason = String(formData.get("reason") ?? "");
  const db = await getDb();
  await setQuoteStatus(db, ctx, id, status, reason || undefined);
  revalidatePath(`/quotes/${id}`);
}

/**
 * Won it: the order, any new part with its routing and material, the credit
 * check and the jobs, in one step. The quantity ordered is chosen per line
 * where the line was priced at more than one (qty_<lineId>).
 */
export async function acceptQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const raw = formObject(formData);
    const input = z.object({ id: reqStr, customerPo: optStr, promisedDate: optDate, offered: optDate }).parse(raw);
    const qtys: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) if (k.startsWith("qty_") && Number(v) > 0) qtys[k.slice(4)] = Number(v);
    const db = await getDb();
    // A date typed over the one offered is the promise. One left as offered is worked out again at the win, for the quantities picked.
    const promisedDate = input.promisedDate && input.promisedDate !== input.offered ? input.promisedDate : null;
    const won = await db.transaction((tx) => winQuote(tx, ctx, input.id, { customerPo: input.customerPo ?? null, qtys, promisedDate }));
    redirect(`/orders/${won.order.id}`);
  });
}

/** On an order: promise the day the schedule gives, on the order, its open lines and their jobs. */
export async function promiseOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ orderId: reqStr, date: dateStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => promiseOrder(tx, ctx, input.orderId, input.date));
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath("/schedule");
    return { ok: "Promised. The jobs are due that day." };
  });
}

const orderLine = z.object({
  itemId: reqStr,
  description: optStr,
  qty: z.coerce.number().positive(),
  unitPrice: optNum,
  discountPct: optNum,
  promisedDate: optDate,
  notes: optStr,
});

const orderHead = z.object({
  id: optStr,
  customerId: reqStr,
  customerPo: optStr,
  program: optStr,
  orderDate: dateStr,
  promisedDate: optDate,
  requestedDate: optDate,
  shipVia: optStr,
  freight: optNum,
  discountPct: optNum,
  termsDays: optNum,
  salesRep: optStr,
  notes: optStr,
  internalNotes: optStr,
  confirm: optStr,
});

function toOrderLines(lines: z.infer<typeof orderLine>[]): OrderLineInput[] {
  return lines.map((l) => ({ itemId: l.itemId, description: l.description ?? null, qty: l.qty, unitPrice: l.unitPrice ?? null, discountPct: l.discountPct ?? null, promisedDate: l.promisedDate ?? null, notes: l.notes ?? null }));
}

export async function createOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const raw = formObject(formData);
    const head = orderHead.parse(raw);
    const lines = z.array(orderLine).min(1, "Add at least one line").parse(formLines(formData));
    const db = await getDb();
    const order = await db.transaction(async (tx) => {
      const o = await createOrder(tx, ctx, { ...head, shipTo: pickAddress(raw, "shipTo"), lines: toOrderLines(lines) });
      if (head.confirm) await confirmOrder(tx, ctx, o.id);
      return o;
    });
    redirect(`/orders/${order.id}`);
  });
}

export async function updateOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const raw = formObject(formData);
    const head = orderHead.parse(raw);
    if (!head.id) throw new Error("Missing order id");
    const lines = z.array(orderLine).min(1, "Add at least one line").parse(formLines(formData));
    const db = await getDb();
    await db.transaction((tx) => updateDraftOrder(tx, ctx, head.id!, { ...head, shipTo: pickAddress(raw, "shipTo"), lines: toOrderLines(lines) }));
    redirect(`/orders/${head.id}`);
  });
}

export async function updateOrderHeaderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const raw = formObject(formData);
    const input = z
      .object({ orderId: reqStr, customerPo: optStr, program: optStr, promisedDate: optDate, requestedDate: optDate, shipVia: optStr, freight: optNum, salesRep: optStr, notes: optStr, internalNotes: optStr, reason: optStr })
      .parse(raw);
    const db = await getDb();
    await db.transaction((tx) =>
      updateOrderHeader(
        tx,
        ctx,
        input.orderId,
        {
          customerPo: input.customerPo ?? null,
          program: input.program ?? null,
          promisedDate: input.promisedDate ?? null,
          requestedDate: input.requestedDate ?? null,
          shipTo: pickAddress(raw, "shipTo") ?? undefined,
          shipVia: input.shipVia ?? null,
          freight: input.freight ?? null,
          salesRep: input.salesRep ?? null,
          notes: input.notes ?? null,
          internalNotes: input.internalNotes ?? null,
        },
        input.reason || "header updated",
      ),
    );
    revalidatePath(`/orders/${input.orderId}`);
    return { ok: "Order updated." };
  });
}

export async function confirmOrderAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "sales.edit");
  const id = String(formData.get("id") ?? "");
  const override = String(formData.get("overrideCredit") ?? "") === "on";
  if (override && ctx.role !== "owner") throw new Error("Only an owner can override a credit hold");
  const db = await getDb();
  await db.transaction((tx) => confirmOrder(tx, ctx, id, { overrideCredit: override }));
  revalidatePath(`/orders/${id}`);
}

export async function confirmOrderFormAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ id: reqStr, overrideCredit: bool.optional() }).parse(formObject(formData));
    if (input.overrideCredit && ctx.role !== "owner") throw new Error("Only an owner can override a credit hold");
    const db = await getDb();
    await db.transaction((tx) => confirmOrder(tx, ctx, input.id, { overrideCredit: !!input.overrideCredit }));
    // The draft card unmounts once the order is confirmed, so land on the fresh page.
    redirect(`/orders/${input.id}`);
  });
}

export async function cancelOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ id: reqStr, reason: reqStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => cancelOrder(tx, ctx, input.id, input.reason));
    revalidatePath(`/orders/${input.id}`);
    return { ok: "Order cancelled." };
  });
}

export async function changeLineAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ lineId: reqStr, orderId: reqStr, qty: optNum, unitPrice: optNum, discountPct: optNum, promisedDate: optDate, reason: reqStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => changeOrderLine(tx, ctx, input.lineId, { qty: input.qty, unitPrice: input.unitPrice, discountPct: input.discountPct, promisedDate: input.promisedDate }, input.reason));
    revalidatePath(`/orders/${input.orderId}`);
    return { ok: "Line changed and logged." };
  });
}

export async function addLineAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ orderId: reqStr, itemId: reqStr, qty: z.coerce.number().positive(), unitPrice: optNum, discountPct: optNum, promisedDate: optDate, reason: optStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => addOrderLine(tx, ctx, input.orderId, { itemId: input.itemId, qty: input.qty, unitPrice: input.unitPrice ?? null, discountPct: input.discountPct ?? null, promisedDate: input.promisedDate ?? null }, input.reason || "line added"));
    revalidatePath(`/orders/${input.orderId}`);
    return { ok: "Line added." };
  });
}

export async function cancelLineAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ lineId: reqStr, orderId: reqStr, reason: reqStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => cancelOrderLine(tx, ctx, input.lineId, input.reason));
    revalidatePath(`/orders/${input.orderId}`);
    return { ok: "Open quantity cancelled." };
  });
}

export async function deleteQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const id = String(formData.get("id") ?? "");
    const db = await getDb();
    const q = await db.transaction((tx) => deleteQuote(tx, ctx, id));
    redirect(`/quotes?assistant=${encodeURIComponent(`${q.number} deleted.`)}`);
  });
}

export async function deleteOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const id = String(formData.get("id") ?? "");
    const db = await getDb();
    const o = await db.transaction((tx) => deleteOrder(tx, ctx, id));
    redirect(`/orders?assistant=${encodeURIComponent(`${o.number} deleted.`)}`);
  });
}
