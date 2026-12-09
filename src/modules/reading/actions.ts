"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { ACCOUNT_SUBTYPES } from "@/lib/db/schema";
import { assertCan, can, requireOrg } from "@/lib/tenancy";
import { dateStr, formLines, formObject, optDate, optNum, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { orgProfile } from "@/modules/platform/service";
import { addPartyFromRead, confirmBillRead, confirmOrderRead, discardRead, loadRead, readAttachedPo, readDocument } from "./service";
import { sampleBill, sampleCustomerPo } from "./samples";

type Kind = "bill" | "order";
const kindOf = (v: FormDataEntryValue | null): Kind => (v === "order" ? "order" : "bill");
const home = (kind: Kind) => (kind === "bill" ? "/bills" : "/orders");

/** Reading a bill is for whoever buys or keeps the books; a customer's PO, for whoever takes orders. */
function mayRead(ctx: Awaited<ReturnType<typeof requireOrg>>, kind: Kind) {
  const caps = kind === "bill" ? ["purchasing.edit", "books.edit"] : ["sales.edit"];
  assertCan(ctx, caps.find((c) => can(ctx.role, c)) ?? caps[0]);
}

export async function readDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const kind = kindOf(formData.get("kind"));
    const ctx = await requireOrg();
    mayRead(ctx, kind);
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: kind === "bill" ? "Choose the bill's PDF or photo first." : "Choose the PO's PDF or photo first." };
    const db = await getDb();
    const { read, again } = await readDocument(db, ctx, { kind, file: { name: file.name, type: file.type, data: Buffer.from(await file.arrayBuffer()) } });
    revalidatePath(home(kind));
    redirect(`${home(kind)}/read/${read.id}${again ? "?again=1" : ""}`);
  });
}

/** In a sample company: a document made from its own records, read like any other. */
export async function readSampleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const kind = kindOf(formData.get("kind"));
    const ctx = await requireOrg();
    mayRead(ctx, kind);
    const db = await getDb();
    if (!(await orgProfile(db, ctx.orgId)).sample) return { error: "Samples are made in the sample companies only." };
    const sample = kind === "bill" ? await sampleBill(db, ctx.orgId) : await sampleCustomerPo(db, ctx.orgId);
    if (!sample) return { error: kind === "bill" ? "Nothing is received and waiting for its bill, so there is no bill to make up. Receive a PO first." : "No customer has ordered yet, so there is no PO to make up." };
    const { read, again } = await readDocument(db, ctx, { kind, file: { name: sample.filename, type: "application/pdf", data: Buffer.from(sample.data) } });
    revalidatePath(home(kind));
    redirect(`${home(kind)}/read/${read.id}${again ? "?again=1" : ""}`);
  });
}

const billLine = z.object({ poLineId: optStr, description: optStr, qty: optNum, unitCost: optNum });

export async function confirmBillReadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "books.edit");
    const head = z
      .object({
        readId: reqStr,
        vendorId: z.string().trim().min(1, "Pick the vendor."),
        poId: optStr,
        vendorRef: optStr,
        billDate: dateStr,
        dueDate: optDate,
        tax: optNum,
        freight: optNum,
        expenseSubtype: z.enum(ACCOUNT_SUBTYPES).optional(),
        notes: optStr,
      })
      .parse(formObject(formData));
    const lines = z.array(billLine).parse(formLines(formData));
    const db = await getDb();
    const bill = await db.transaction((tx) =>
      confirmBillRead(tx, ctx, head.readId, {
        vendorId: head.vendorId,
        poId: head.poId || null,
        vendorRef: head.vendorRef ?? null,
        billDate: head.billDate,
        dueDate: head.dueDate ?? null,
        tax: head.tax ?? 0,
        freight: head.freight ?? 0,
        expenseSubtype: head.expenseSubtype,
        notes: head.notes ?? null,
        lines: lines.map((l) => ({ poLineId: head.poId ? (l.poLineId ?? null) : null, description: l.description ?? "", qty: l.qty ?? 0, unitCost: l.unitCost ?? 0 })),
      }),
    );
    revalidatePath("/bills");
    redirect(`/bills/${bill.id}`);
  });
}

const orderLine = z.object({ itemId: optStr, qty: optNum, unitPrice: optNum, promisedDate: optDate });

export async function confirmOrderReadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const head = z
      .object({ readId: reqStr, customerId: z.string().trim().min(1, "Pick the customer."), customerPo: optStr, orderDate: dateStr, requestedDate: optDate, notes: optStr })
      .parse(formObject(formData));
    const lines = z.array(orderLine).parse(formLines(formData));
    const db = await getDb();
    const order = await db.transaction((tx) =>
      confirmOrderRead(tx, ctx, head.readId, {
        customerId: head.customerId,
        customerPo: head.customerPo ?? null,
        orderDate: head.orderDate,
        requestedDate: head.requestedDate ?? null,
        notes: head.notes ?? null,
        lines: lines.map((l) => ({ itemId: l.itemId ?? "", qty: l.qty ?? 0, unitPrice: l.unitPrice ?? null, promisedDate: l.promisedDate ?? null })),
      }),
    );
    revalidatePath("/orders");
    redirect(`/orders/${order.id}`);
  });
}

export async function discardReadAction(formData: FormData) {
  const ctx = await requireOrg();
  const db = await getDb();
  const read = await loadRead(db, ctx.orgId, String(formData.get("readId") ?? ""));
  if (!read) redirect("/bills");
  mayRead(ctx, read.kind);
  await discardRead(db, ctx, read.id);
  revalidatePath(home(read.kind));
  redirect(read.orderId ? `/orders/${read.orderId}` : home(read.kind));
}

/** The PO attached to a draft order, read for it. */
export async function readAttachedPoAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    mayRead(ctx, "order");
    const db = await getDb();
    const { read } = await readAttachedPo(db, ctx, String(formData.get("orderId") ?? ""));
    redirect(`/orders/read/${read.id}`);
  });
}

/** The sender is not on file: add them from the document and match it again. */
export async function addPartyFromReadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const db = await getDb();
    const readId = String(formData.get("readId") ?? "");
    const read = await loadRead(db, ctx.orgId, readId);
    if (!read) return { error: "That document is not here." };
    await db.transaction((tx) => addPartyFromRead(tx, ctx, read.id));
    revalidatePath(`${home(read.kind)}/read/${read.id}`);
    redirect(`${home(read.kind)}/read/${read.id}`);
  });
}
