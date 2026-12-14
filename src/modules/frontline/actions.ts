"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { attachments, items, locations, purchaseOrders, salesOrderLines, workOrderMaterials, workOrderOperations, workOrders, type DeviceKind } from "@/lib/db/schema";
import { requireOrg, assertCan, Locked } from "@/lib/tenancy";
import { destroySession } from "@/lib/auth/session";
import { formLines, formObject, optNum, optStr, reqStr, withFormErrors } from "@/lib/forms";
import { NeedsConfirmation } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { fmtQty, round4 } from "@/lib/money";
import { isDemo, sharedSamples } from "@/lib/env";
import type { ActionState } from "@/components/ui/form";
import { backflushedMaterials, clockIn, clockOut, completeWorkOrder, issueMaterial } from "@/modules/production/service";
import { onHand, transferStock } from "@/modules/inventory/service";
import { linesWithoutLot, NoLotGiven, receivePurchaseOrder, type ReceiveLine } from "@/modules/purchasing/service";
import { createShipment, shipShipment } from "@/modules/shipping/service";
import { addExpense, logTime, startTimer, stopTimer } from "@/modules/projects/service";
import { storeFile } from "@/modules/documents/storage";
import { storeUpload } from "@/modules/documents/attach";
import { addFoundLine, createCountSession, enterCount } from "@/modules/counts/service";
import { createDevice, employeeByPin, freePin, newJoinCode, pinAttempt, revokeDevice, setEmployeePin, updateDevice } from "./service";
import { clearDeviceCookie, clearPersonCookie, currentDevice, requireGo, setDeviceCookie, setPersonCookie } from "./session";
import { resolveCode } from "./resolve";
import { pickKit } from "@/modules/contract/kits";
import { serialWords } from "@/modules/contract/serials";

/** Back to the front-line home with a line saying what happened. */
function done(message: string, to = "/go"): never {
  redirect(`${to}${to.includes("?") ? "&" : "?"}done=${encodeURIComponent(message)}`);
}

// --- Setting devices up (office side) -------------------------------------------

const deviceInput = z.object({ name: optStr, kind: z.enum(["shared", "personal"]).default("shared"), locationId: optStr });

/** Use the browser you are in as a front-line device. A shared tablet signs you out of the office side. */
export async function enrolThisBrowserAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    if (ctx.role !== "owner" && ctx.role !== "office") return { error: "Ask an owner or the office to set this device up." };
    if (ctx.locked) throw new Locked(ctx.access.why);
    const input = deviceInput.parse(formObject(formData));
    const db = await getDb();
    const d = await createDevice(db, ctx, { name: input.name ?? "", kind: input.kind as DeviceKind, locationId: input.locationId ?? null, enrolNow: true });
    await setDeviceCookie(d.id, ctx.orgId);
    // Nobody at a shared tablet should land in the office side; a demo keeps both open.
    const demo = isDemo() || sharedSamples();
    if (d.kind === "shared" && !demo) await destroySession();
    redirect("/go");
  });
}

/** A link (and QR) that sets up another phone or tablet when opened there. */
export async function createDeviceLinkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = deviceInput.parse(formObject(formData));
    const db = await getDb();
    await createDevice(db, ctx, { name: input.name ?? "", kind: input.kind as DeviceKind, locationId: input.locationId ?? null });
    revalidatePath("/settings");
    return { ok: "Open the link below on the phone or tablet, or scan its code with the camera." };
  });
}

export async function newDeviceLinkAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await newJoinCode(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath("/settings");
}

export async function updateDeviceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = deviceInput.extend({ id: reqStr }).parse(formObject(formData));
    const db = await getDb();
    await updateDevice(db, ctx, input.id, { name: input.name, kind: input.kind as DeviceKind, locationId: input.locationId ?? null });
    revalidatePath("/settings");
    return { ok: "Saved." };
  });
}

export async function revokeDeviceAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await revokeDevice(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath("/settings");
}

/** Set, make up or clear a person's PIN (People). */
export async function setPinAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z.object({ employeeId: reqStr, pin: optStr, make: optStr, clear: optStr }).parse(formObject(formData));
    const db = await getDb();
    if (input.clear) {
      await setEmployeePin(db, ctx, input.employeeId, null);
      revalidatePath("/people");
      return { ok: "PIN removed." };
    }
    const pin = input.make ? await freePin(db, ctx.orgId) : (input.pin ?? "");
    await setEmployeePin(db, ctx, input.employeeId, pin);
    revalidatePath("/people");
    return { ok: input.make ? `New PIN: ${pin}. Tell them; it is not shown again.` : "PIN saved." };
  });
}

// --- Signing in on a device ----------------------------------------------------------

export async function pinSignInAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const device = await currentDevice();
    if (!device) redirect("/go");
    const pin = String(formData.get("pin") ?? "").trim();
    const db = await getDb();
    const { devices } = await import("@/lib/db/schema");
    const [row] = await db.select({ lockedUntil: devices.lockedUntil }).from(devices).where(eq(devices.id, device.id));
    if (row?.lockedUntil && row.lockedUntil.getTime() > Date.now()) return { error: "Too many wrong PINs. Wait a minute and try again." };
    const e = await employeeByPin(db, device.orgId, pin);
    const lock = await pinAttempt(db, device.id, !!e);
    if (!e) return { error: lock.locked ? "Too many wrong PINs. Wait a minute and try again." : "That PIN is not right." };
    await setPersonCookie(e.id, device);
    // Back to what was scanned before the PIN was asked for; only ever a front-line screen.
    const next = String(formData.get("next") ?? "");
    redirect(/^\/go\/[\w/-]+(\?[\w=&%.-]*)?$/.test(next) ? next : "/go");
  });
}

export async function goSignOutAction() {
  await clearPersonCookie();
  redirect("/go");
}

/** Forget this device (the owner can also remove it in Settings). */
export async function forgetDeviceAction() {
  await clearDeviceCookie();
  redirect("/go");
}

/** Keep the person signed in for another stretch after each thing they do. */
async function stillHere() {
  const ctx = await requireGo();
  await setPersonCookie(ctx.employee.id, ctx.device);
  return ctx;
}

// --- Making things -----------------------------------------------------------------------

export async function goStartAction(formData: FormData) {
  const ctx = await stillHere();
  const operationId = String(formData.get("operationId") ?? "");
  const db = await getDb();
  const [op] = await db
    .select({ name: workOrderOperations.name, wo: workOrders.number })
    .from(workOrderOperations)
    .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
    .where(and(eq(workOrderOperations.id, operationId), eq(workOrderOperations.orgId, ctx.orgId)));
  let message = "";
  try {
    await db.transaction((tx) => clockIn(tx, ctx.actor, { operationId, employeeId: ctx.employee.id }));
    message = `Started ${op?.wo} · ${op?.name}`;
  } catch (e) {
    message = (e as Error).message;
  }
  done(message);
}

/** Pause (clock out, step not finished) or done (clock out with quantities; the step may be finished). */
export async function goStopAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z
      .object({ laborEntryId: reqStr, mode: z.enum(["pause", "done"]), qtyGood: optNum, qtyScrap: optNum, scrapReason: optStr, finished: optStr, force: optStr })
      .parse(formObject(formData));
    const db = await getDb();
    const r = await db.transaction((tx) =>
      clockOut(tx, ctx.actor, {
        laborEntryId: input.laborEntryId,
        qtyGood: input.mode === "done" ? (input.qtyGood ?? 0) : 0,
        qtyScrap: input.mode === "done" ? (input.qtyScrap ?? 0) : 0,
        scrapReason: input.scrapReason ?? null,
        operationComplete: input.mode === "done" && !!input.finished,
        allowNegative: input.force === "1",
      }),
    );
    const { laborEntries } = await import("@/lib/db/schema");
    const [entry] = await db.select({ opId: laborEntries.workOrderOperationId }).from(laborEntries).where(eq(laborEntries.id, input.laborEntryId));
    const [op] = entry ? await db.select().from(workOrderOperations).where(eq(workOrderOperations.id, entry.opId)) : [];
    const [wo] = op ? await db.select().from(workOrders).where(eq(workOrders.id, op.workOrderId)) : [];
    const hours = `${r.hours.toFixed(2)} h`;
    if (input.mode === "pause") done(`Paused ${wo?.number ?? ""}: ${hours} logged`);
    const left = wo
      ? await db
          .select({ id: workOrderOperations.id })
          .from(workOrderOperations)
          .where(and(eq(workOrderOperations.workOrderId, wo.id), sql`${workOrderOperations.status} <> 'complete'`))
      : [];
    const used = r.backflushed ? `, ${r.backflushed} part${r.backflushed > 1 ? "s" : ""} used from stock` : "";
    // Every step done: straight to finishing the job.
    if (wo && !left.length) done(`${op?.name} done: ${hours}${used}. Every step is done; finish the job.`, `/go/wo/${wo.id}`);
    done(`${op?.name ?? "Step"} on ${wo?.number ?? ""}: ${hours}${used}`);
  }, formData);
}

/** Finished units into stock: the job is complete. */
export async function goFinishJobAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ workOrderId: reqStr, qtyGood: z.coerce.number().min(0), qtyScrap: optNum, scrapReason: optStr, locationId: reqStr, force: optStr }).parse(formObject(formData));
    const db = await getDb();
    const { orgs } = await import("@/lib/db/schema");
    const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
    const r = await db.transaction((tx) =>
      completeWorkOrder(tx, ctx.actor, {
        workOrderId: input.workOrderId,
        qtyGood: input.qtyGood,
        qtyScrap: input.qtyScrap ?? 0,
        scrapReason: input.scrapReason ?? null,
        locationId: input.locationId,
        overheadPct: org?.settings.overheadPct ?? 0,
        allowNegative: input.force === "1",
      }),
    );
    const [wo] = await db.select({ number: workOrders.number }).from(workOrders).where(eq(workOrders.id, input.workOrderId));
    done(`${wo?.number} finished: ${fmtQty(r.good)} into stock${r.serials.length ? `, numbered ${serialWords(r.serials)}` : ""}`);
  }, formData);
}

/** Issue everything a job still needs from one place, asking before anything goes below zero. */
export async function goIssueAllAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ workOrderId: reqStr, locationId: reqStr, force: optStr }).parse(formObject(formData));
    const db = await getDb();
    const n = await db.transaction(async (tx) => {
      const mats = await tx.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, input.workOrderId));
      // Parts used at a backflush step come off the shelf when that step reports.
      const automatic = await backflushedMaterials(tx, input.workOrderId);
      const todo = mats
        .filter((m) => !automatic.has(m.id))
        .map((m) => ({ m, qty: round4(Number(m.qtyRequired) - Number(m.qtyIssued)) }))
        .filter((x) => x.qty > 0);
      if (!todo.length) return 0;
      if (input.force !== "1") {
        const short: string[] = [];
        for (const t of todo) {
          const here = await onHand(tx, ctx.orgId, t.m.itemId, input.locationId);
          if (here + 1e-9 < t.qty) {
            const [it] = await tx.select({ sku: items.sku }).from(items).where(eq(items.id, t.m.itemId));
            short.push(`${it?.sku} (${fmtQty(here)} here, ${fmtQty(t.qty)} needed)`);
          }
        }
        if (short.length) throw new NeedsConfirmation(`Not enough here: ${short.join("; ")}. Issue it all anyway and count the shelf later?`, "Issue anyway");
      }
      for (const t of todo) await issueMaterial(tx, ctx.actor, { workOrderId: input.workOrderId, itemId: t.m.itemId, qty: t.qty, locationId: input.locationId, allowNegative: true });
      return todo.length;
    });
    done(n ? `${n} part${n > 1 ? "s" : ""} issued to the job` : "Everything was already issued", `/go/wo/${input.workOrderId}`);
  }, formData);
}

/** The kit is pulled: what was taken from each place and lot is issued to the job. */
export async function goPickKitAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const { workOrderId } = z.object({ workOrderId: reqStr }).parse(formObject(formData));
    const picks = z.array(z.object({ itemId: reqStr, locationId: reqStr, lotNumber: optStr, qty: z.coerce.number().min(0).optional() })).parse(formLines(formData));
    const db = await getDb();
    const r = await db.transaction((tx) => pickKit(tx, ctx.actor, workOrderId, picks.map((p) => ({ itemId: p.itemId, locationId: p.locationId, lotNumber: p.lotNumber ?? null, qty: p.qty ?? 0 }))));
    if (r.state === "picked") done(`Kit picked for ${r.number}`, `/go/wo/${workOrderId}`);
    done(`${r.picked} ${r.picked === 1 ? "pick" : "picks"} issued. Still to pull: ${r.open.map((o) => `${o.sku} ${fmtQty(o.need)}`).join(", ")}`, `/go/kit/${workOrderId}`);
  }, formData);
}

// --- Stock ---------------------------------------------------------------------------------

/** Receive a delivery: each line's quantity (all that is due unless changed), into one place. */
export async function goReceiveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ poId: reqStr, locationId: reqStr, packingSlip: optStr, force: optStr }).parse(formObject(formData));
    const rows = formLines(formData)
      .map((l) => ({ poLineId: l.poLineId ?? "", row: l.row, qty: Number(l.qty ?? 0), lotNumber: l.lotNumber || null }))
      .filter((l) => l.poLineId && l.qty > 0);
    if (!rows.length) return { error: "Nothing to receive: every quantity is zero." };
    const db = await getDb();
    if (!input.force) {
      const missing = await linesWithoutLot(db, ctx.orgId, input.poId, rows);
      if (missing.length) throw new NoLotGiven(missing);
    }
    // A photo of the cert taken at the dock goes to storage first, then the receipt is one transaction.
    const lines: ReceiveLine[] = [];
    for (const { row, ...l } of rows) {
      const file = row === undefined ? null : formData.get(`lines[${row}][cert]`);
      lines.push({ ...l, locationId: input.locationId, cert: file instanceof File && file.size > 0 ? await storeUpload(ctx.orgId, file) : null });
    }
    const r = await db.transaction((tx) =>
      receivePurchaseOrder(tx, ctx.actor, {
        poId: input.poId,
        packingSlip: input.packingSlip ?? null,
        notes: `Received by ${ctx.employee.name} on ${ctx.device.name}`,
        lines,
      }),
    );
    const [po] = await db.select({ number: purchaseOrders.number }).from(purchaseOrders).where(eq(purchaseOrders.id, input.poId));
    done(`${po?.number ?? ""} received: ${lines.length} line${lines.length > 1 ? "s" : ""} (${r.number})`);
  }, formData);
}

/** Move stock between two places, asking before the first goes below zero. */
export async function goMoveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z
      .object({ itemId: reqStr, fromLocationId: reqStr, toLocationId: reqStr, qty: z.coerce.number().positive("Enter how many"), lotNumber: optStr, force: optStr })
      .parse(formObject(formData));
    if (input.fromLocationId === input.toLocationId) return { error: "Pick two different places." };
    const db = await getDb();
    const [it] = await db
      .select()
      .from(items)
      .where(and(eq(items.id, input.itemId), eq(items.orgId, ctx.orgId)));
    if (!it) return { error: "Item not found." };
    const here = await onHand(db, ctx.orgId, it.id, input.fromLocationId);
    if (input.force !== "1" && here + 1e-9 < input.qty) {
      const [loc] = await db.select({ code: locations.code }).from(locations).where(eq(locations.id, input.fromLocationId));
      throw new NeedsConfirmation(`Only ${fmtQty(here)} ${it.uom} of ${it.sku} at ${loc?.code} by the book. Move ${fmtQty(input.qty)} anyway?`, "Move anyway");
    }
    await db.transaction(async (tx) => {
      const out = await transferStock(tx, {
        orgId: ctx.orgId,
        userId: ctx.actor.userId,
        itemId: it.id,
        fromLocationId: input.fromLocationId,
        toLocationId: input.toLocationId,
        qty: input.qty,
        lotNumber: input.lotNumber ?? null,
        memo: `Moved by ${ctx.employee.name}`,
        allowNegative: true,
      });
      return out;
    });
    const [to] = await db.select({ code: locations.code }).from(locations).where(eq(locations.id, input.toLocationId));
    done(`${fmtQty(input.qty)} ${it.uom} of ${it.sku} moved to ${to?.code}`);
  }, formData);
}

// --- Counting ------------------------------------------------------------------------------------

export async function goCountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ lineId: reqStr, sessionId: reqStr, countedQty: z.coerce.number().min(0, "A count cannot be below zero") }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => enterCount(tx, ctx.actor, { lineId: input.lineId, countedQty: input.countedQty, employeeId: ctx.employee.id }));
    redirect(`/go/count/${input.sessionId}`);
  });
}

/** Something on the shelf that is not on the sheet. */
export async function goCountFoundAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ sessionId: reqStr, code: reqStr, locationId: reqStr, countedQty: z.coerce.number().min(0), lotNumber: optStr }).parse(formObject(formData));
    const db = await getDb();
    const found = await resolveCode(db, ctx.orgId, input.code);
    if (found?.kind !== "item") return { error: `No product with the code ${input.code}.` };
    await db.transaction((tx) =>
      addFoundLine(tx, ctx.actor, {
        sessionId: input.sessionId,
        itemId: found.id,
        locationId: input.locationId,
        lotNumber: input.lotNumber ?? found.lot ?? null,
        countedQty: input.countedQty,
        employeeId: ctx.employee.id,
      }),
    );
    redirect(`/go/count/${input.sessionId}`);
  });
}

/** Count a place or an item now: a short sheet, opened straight away. */
export async function goStartCountAction(formData: FormData) {
  const ctx = await stillHere();
  const kind = String(formData.get("kind") ?? "");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  let sessionId = "";
  try {
    const s = await db.transaction((tx) =>
      kind === "location" ? createCountSession(tx, ctx.actor, { kind: "location", locationId: id }) : createCountSession(tx, ctx.actor, { kind: "items", itemIds: [id], label: "Spot count" }),
    );
    sessionId = s.id;
  } catch (e) {
    done((e as Error).message);
  }
  redirect(`/go/count/${sessionId}`);
}

// --- Shipping ------------------------------------------------------------------------------------

/** Ship what is ready on an order: each line's quantity, from one place. */
export async function goShipOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ orderId: reqStr, locationId: reqStr, carrier: optStr, tracking: optStr, force: optStr }).parse(formObject(formData));
    const lines = formLines(formData)
      .map((l) => ({ orderLineId: l.orderLineId ?? "", qty: Number(l.qty ?? 0), lotNumber: l.lotNumber || null }))
      .filter((l) => l.orderLineId && l.qty > 0);
    if (!lines.length) return { error: "Nothing to ship: every quantity is zero." };
    const db = await getDb();
    if (input.force !== "1") {
      const short: string[] = [];
      for (const l of lines) {
        const [ol] = await db
          .select({ itemId: salesOrderLines.itemId, sku: items.sku, type: items.type })
          .from(salesOrderLines)
          .innerJoin(items, eq(items.id, salesOrderLines.itemId))
          .where(eq(salesOrderLines.id, l.orderLineId));
        if (!ol || ol.type === "service") continue;
        const here = await onHand(db, ctx.orgId, ol.itemId, input.locationId);
        if (here + 1e-9 < l.qty) short.push(`${ol.sku} (${fmtQty(here)} here, ${fmtQty(l.qty)} to ship)`);
      }
      if (short.length) throw new NeedsConfirmation(`Not enough here by the book: ${short.join("; ")}. Ship anyway?`, "Ship anyway");
    }
    const sh = await db.transaction(async (tx) => {
      const s = await createShipment(tx, ctx.actor, {
        orderId: input.orderId,
        carrier: input.carrier ?? null,
        tracking: input.tracking ?? null,
        notes: `Shipped by ${ctx.employee.name}`,
        lines: lines.map((l) => ({ ...l, locationId: input.locationId })),
      });
      await shipShipment(tx, ctx.actor, s.id, { allowNegative: input.force === "1" });
      return s;
    });
    done(`${sh.number} shipped`);
  }, formData);
}

/** A shipment packed in the office goes out. */
export async function goShipShipmentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ shipmentId: reqStr, tracking: optStr, force: optStr }).parse(formObject(formData));
    const db = await getDb();
    const { shipments } = await import("@/lib/db/schema");
    const [sh] = await db
      .select()
      .from(shipments)
      .where(and(eq(shipments.id, input.shipmentId), eq(shipments.orgId, ctx.orgId)));
    if (!sh) return { error: "Shipment not found." };
    await db.transaction(async (tx) => {
      if (input.tracking) await tx.update(shipments).set({ tracking: input.tracking, updatedAt: new Date() }).where(eq(shipments.id, sh.id));
      await shipShipment(tx, ctx.actor, sh.id, { allowNegative: input.force === "1" });
    });
    done(`${sh.number} shipped`);
  }, formData);
}

// --- Projects ------------------------------------------------------------------------------------

export async function goTimerAction(formData: FormData) {
  const ctx = await stillHere();
  const projectId = String(formData.get("projectId") ?? "");
  const stop = String(formData.get("stop") ?? "");
  const db = await getDb();
  let message = "";
  try {
    if (stop) {
      const t = await db.transaction((tx) => stopTimer(tx, ctx.actor, stop));
      message = `Timer stopped: ${Number(t.hours).toFixed(1)} h logged`;
    } else {
      const taskId = String(formData.get("taskId") ?? "") || null;
      await db.transaction((tx) => startTimer(tx, ctx.actor, { projectId, employeeId: ctx.employee.id, taskId }));
      message = "Timer running";
    }
  } catch (e) {
    message = (e as Error).message;
  }
  done(message, projectId ? `/go/project/${projectId}` : "/go");
}

export async function goLogTimeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ projectId: reqStr, hours: z.coerce.number().positive("Enter the hours"), taskId: optStr, notes: optStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => logTime(tx, ctx.actor, { projectId: input.projectId, employeeId: ctx.employee.id, hours: input.hours, taskId: input.taskId ?? null, notes: input.notes ?? null }));
    done(`${input.hours} h logged`, `/go/project/${input.projectId}`);
  });
}

const MAX_RECEIPT = 4 * 1024 * 1024;

/** An expense with a photo of the receipt, kept on the expense. */
export async function goExpenseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const input = z.object({ projectId: reqStr, amount: z.coerce.number().positive("Enter the amount"), description: reqStr }).parse(formObject(formData));
    const photo = formData.get("photo");
    const file = photo instanceof File && photo.size > 0 ? photo : null;
    if (file && file.size > MAX_RECEIPT) return { error: "That photo is too large; take it again a little further away." };
    const db = await getDb();
    const stored = file ? await storeFile(ctx.orgId, file.name || "receipt.jpg", Buffer.from(await file.arrayBuffer()), file.type || "image/jpeg") : null;
    await db.transaction(async (tx) => {
      const e = await addExpense(tx, ctx.actor, { projectId: input.projectId, description: input.description, amount: input.amount, notes: `Added by ${ctx.employee.name}` });
      if (stored && file) {
        await tx.insert(attachments).values({
          orgId: ctx.orgId,
          entityType: "project-expense",
          entityId: e.id,
          filename: file.name || "receipt.jpg",
          mime: file.type || "image/jpeg",
          size: stored.size,
          storageKey: stored.key,
          kind: "receipt",
          note: input.description,
          uploadedBy: ctx.actor.userId,
        });
      }
      await audit(tx, { ...ctx.actor, action: "project.expense_go", entityType: "project", entityId: input.projectId, data: { expenseId: e.id, receipt: !!stored, employeeId: ctx.employee.id } });
    });
    done(`Expense added${stored ? " with the receipt" : ""}`, `/go/project/${input.projectId}`);
  });
}

// --- Scanning --------------------------------------------------------------------------------------

/** A code typed or read by a scanner: open whatever it names. */
export async function goScanAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await stillHere();
    const code = String(formData.get("code") ?? "").trim();
    if (!code) return { error: "Scan or type a code." };
    const db = await getDb();
    const hit = await resolveCode(db, ctx.orgId, code);
    if (!hit) return { error: `Nothing here has the code ${code}.` };
    redirect(hit.go);
  });
}
