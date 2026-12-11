import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { putBackSamples, readImage } from "@/lib/db/sample-image";
import { JOB_SHOP } from "@/lib/db/seed-jobshop";
import { demoUsers, seedServices } from "@/lib/db/fixtures/older-trades";
import { bomLines, bomRevisions, employees, inventoryTransactions, items, journalEntries, locations, orgs, routingOperations, routings, users, workOrderMaterials } from "@/lib/db/schema";
import { onHand } from "@/modules/inventory/service";
import { addDays, today } from "@/lib/money";
import { abcClasses, accuracyByLocation, countDetail, createCountSession, enterCount, isRight, postCount, requestRecount } from "@/modules/counts/service";
import { clockIn, clockOut, completeWorkOrder, createWorkOrder, issueMaterial, releaseWorkOrder, ShortStockError } from "@/modules/production/service";

/**
 * Checkpoint 5: counting the shelf, backflush and the question asked before
 * stock goes below zero, on the sample factory loaded from the demo image.
 */
let db: Db;
let orgId = "";
/** What the book says for one count line: its item at its location, in its lot. */
const bookOf = async (l: { itemId: string; locationId: string; lotNumber: string | null }) => {
  const [r] = await db
    .select({ q: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .where(
      and(
        eq(inventoryTransactions.itemId, l.itemId),
        eq(inventoryTransactions.locationId, l.locationId),
        l.lotNumber ? eq(inventoryTransactions.lotNumber, l.lotNumber) : sql`${inventoryTransactions.lotNumber} is null`,
      ),
    );
  return Number(r.q);
};
let actor = { orgId: "", userId: "" };
let main = "";
const sku: Record<string, string> = {};

beforeAll(async () => {
  db = await createTestDb();
  const image = await readImage();
  await db.transaction((tx) => putBackSamples(tx, image));
  const [org] = await db.select().from(orgs).where(eq(orgs.name, "Northline Kitting & Assembly"));
  orgId = org.id;
  const [owner] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
  actor = { orgId, userId: owner.id };
  const [loc] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.code, "MAIN")));
  main = loc.id;
  for (const i of await db.select({ id: items.id, sku: items.sku }).from(items).where(eq(items.orgId, orgId))) sku[i.sku] = i.id;
}, 120_000);

describe("cycle counts", () => {
  it("sorts items into A, B and C by what they are worth in use", async () => {
    const classes = await abcClasses(db, orgId);
    const counts = { A: 0, B: 0, C: 0 };
    for (const c of classes.values()) counts[c] += 1;
    expect(counts.A).toBeGreaterThan(0);
    expect(counts.B).toBeGreaterThan(0);
    expect(counts.C).toBeGreaterThan(counts.A);
  });

  it("counts what is due on a short sheet, and leaves off what was counted lately", async () => {
    const { cancelCount, dueForCounting, lastCounted, COUNT_EVERY_DAYS } = await import("@/modules/counts/service");
    const due = await dueForCounting(db, orgId);
    const last = await lastCounted(db, orgId);
    // The samples carry weeks of counts: nothing on the due list was counted within its class's interval.
    expect(last.size).toBeGreaterThan(0);
    for (const d of due) if (d.lastAt) expect(addDays(d.lastAt, COUNT_EVERY_DAYS[d.cls]) <= today()).toBe(true);
    // A items come first.
    const order = due.map((d) => d.cls).join("");
    expect(order).toBe([...order].sort().join(""));
    const s = await db.transaction((tx) => createCountSession(tx, actor, { kind: "due" }));
    const d = await countDetail(db, orgId, s.id);
    expect(d.lines.length).toBeGreaterThan(0);
    expect(d.lines.length).toBeLessThanOrEqual(30);
    expect(d.lines.every((l) => due.some((x) => x.itemId === l.itemId))).toBe(true);
    await db.transaction((tx) => cancelCount(tx, actor, s.id));
  });

  it("counts a location blind, posts only the difference, and scores the location", async () => {
    const s = await db.transaction((tx) => createCountSession(tx, actor, { kind: "location", locationId: main }));
    expect(s.number).toMatch(/^CC-\d{5}$/);
    let detail = await countDetail(db, orgId, s.id);
    expect(detail.lines.length).toBeGreaterThan(10);
    expect(detail.lines.every((l) => l.status === "pending" && l.bookQty === null)).toBe(true);

    const plate = detail.lines.find((l) => l.itemId === sku["AL-PLATE-6x6"])!;
    const plateBefore = await onHand(db, orgId, sku["AL-PLATE-6x6"], main);
    const plateBook = await bookOf(plate);
    // Everything matches except a fifth of the plates missing (and any spot the book has below zero, which is found empty).
    const negative = new Set<string>();
    const missing = Math.ceil(plateBook / 5);
    for (const l of detail.lines) {
      const book = await bookOf(l);
      if (book < 0) negative.add(l.id);
      await db.transaction((tx) => enterCount(tx, actor, { lineId: l.id, countedQty: l.id === plate.id ? book - missing : Math.max(0, book) }));
    }
    detail = await countDetail(db, orgId, s.id);
    expect(detail.session.status).toBe("review");
    expect(detail.lines.find((l) => l.id === plate.id)!.variance).toBe(-missing);
    expect(detail.right).toBe(detail.counted - 1 - negative.size);

    // A recount reopens the sheet; the second count is right.
    await db.transaction((tx) => requestRecount(tx, actor, s.id, [plate.id]));
    expect((await countDetail(db, orgId, s.id)).session.status).toBe("open");
    await db.transaction((tx) => enterCount(tx, actor, { lineId: plate.id, countedQty: plateBook - 1 }));

    // Stock that moves after the count is not a variance: screws leave the shelf before posting.
    const screws = detail.lines.find((l) => l.itemId === sku["SCR-M4-12"])!;
    const { moveStock } = await import("@/modules/inventory/service");
    await db.transaction((tx) => moveStock(tx, { orgId, itemId: screws.itemId, locationId: screws.locationId, lotNumber: screws.lotNumber, qty: -10, type: "scrap", glEvent: "inventory.scrap" }));
    const screwsBefore = await bookOf(screws);
    const before = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(journalEntries)
      .where(eq(journalEntries.orgId, orgId));
    const r = await db.transaction((tx) => postCount(tx, actor, s.id));
    expect(r.lines).toBe(detail.lines.length);
    expect(r.down).toBeGreaterThan(0);
    expect(await onHand(db, orgId, sku["AL-PLATE-6x6"], main)).toBe(plateBefore - 1);
    expect(await bookOf(screws)).toBe(screwsBefore);
    const after = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(journalEntries)
      .where(eq(journalEntries.orgId, orgId));
    expect(after[0].n - before[0].n).toBe(1 + negative.size);
    const adj = await db
      .select()
      .from(inventoryTransactions)
      .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.refType, "count"), eq(inventoryTransactions.refId, s.id)));
    expect(adj).toHaveLength(1 + negative.size);
    expect(adj.some((a) => a.itemId === sku["AL-PLATE-6x6"] && Number(a.qty) === -1)).toBe(true);

    // Today's lines only: the samples carry weeks of earlier counts.
    const acc = await accuracyByLocation(db, orgId, today());
    const m = acc.find((a) => a.locationId === main)!;
    expect(m.lines).toBe(detail.lines.length);
    // The recount was one plate short: right or not depends on the plate's class.
    expect(m.right).toBe(m.lines - negative.size - (isRight(plateBook, plateBook - 1, plate.abcClass) ? 0 : 1));
  }, 120_000);
});

describe("backflush", () => {
  let bracket = "";
  let emp = "";
  beforeAll(async () => {
    bracket = sku["SA-BRACKET-L"];
    const [rt] = await db
      .select()
      .from(routings)
      .where(and(eq(routings.itemId, bracket), eq(routings.status, "active")));
    await db
      .update(routingOperations)
      .set({ backflush: true })
      .where(and(eq(routingOperations.routingId, rt.id), sql`${routingOperations.seq} in (10, 30)`));
    const [rev] = await db
      .select()
      .from(bomRevisions)
      .where(and(eq(bomRevisions.itemId, bracket), eq(bomRevisions.status, "active")));
    await db
      .update(bomLines)
      .set({ opSeq: 10 })
      .where(and(eq(bomLines.bomRevisionId, rev.id), eq(bomLines.componentItemId, sku["AL-PLATE-6x6"])));
    const [e] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.name, "Luis Ortega")));
    emp = e.id;
  });

  const mats = async (woId: string) => {
    const rows = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, woId));
    return Object.fromEntries(rows.map((r) => [Object.entries(sku).find(([, id]) => id === r.itemId)![0], { req: Number(r.qtyRequired), issued: Number(r.qtyIssued), step: r.opSeq }]));
  };
  const opAt = async (woId: string, seq: number) => {
    const { workOrderOperations } = await import("@/lib/db/schema");
    const [op] = await db
      .select()
      .from(workOrderOperations)
      .where(and(eq(workOrderOperations.workOrderId, woId), eq(workOrderOperations.seq, seq)));
    return op;
  };

  it("issues each step's parts as the step reports, and the rest at completion", async () => {
    const wo = await db.transaction(async (tx) => {
      const w = await createWorkOrder(tx, actor, { itemId: bracket, qty: 10 });
      await releaseWorkOrder(tx, actor, w.id);
      return w;
    });
    expect((await mats(wo.id))["AL-PLATE-6x6"].step).toBe(10);
    expect((await opAt(wo.id, 10)).backflush).toBe(true);
    const plates = await onHand(db, orgId, sku["AL-PLATE-6x6"], main);

    const report = async (seq: number, good: number) => {
      const op = await opAt(wo.id, seq);
      return db.transaction(async (tx) => {
        const entry = await clockIn(tx, actor, { operationId: op.id, employeeId: emp });
        return clockOut(tx, actor, { laborEntryId: entry.id, qtyGood: good });
      });
    };
    const r1 = await report(10, 4);
    expect(r1.backflushed).toBe(1);
    expect((await mats(wo.id))["AL-PLATE-6x6"].issued).toBe(4);
    expect((await mats(wo.id))["SCR-M4-12"].issued).toBe(0);
    await report(10, 6);
    expect((await mats(wo.id))["AL-PLATE-6x6"].issued).toBe(10);
    expect(await onHand(db, orgId, sku["AL-PLATE-6x6"], main)).toBe(plates - 10);
    // Step 20 is not backflush: reporting it issues nothing.
    expect((await report(20, 10)).backflushed).toBe(0);

    const done = await db.transaction((tx) => completeWorkOrder(tx, actor, { workOrderId: wo.id, qtyGood: 10, locationId: main }));
    const m = await mats(wo.id);
    expect(m["SCR-M4-12"].issued).toBe(40);
    expect(done.totalCost).toBeGreaterThan(10 * 11);
  }, 60_000);

  it("counts what was issued by hand, so nothing is issued twice", async () => {
    const wo = await db.transaction(async (tx) => {
      const w = await createWorkOrder(tx, actor, { itemId: bracket, qty: 6 });
      await releaseWorkOrder(tx, actor, w.id);
      await issueMaterial(tx, actor, { workOrderId: w.id, itemId: sku["AL-PLATE-6x6"], qty: 4, locationId: main });
      return w;
    });
    const op = await opAt(wo.id, 10);
    await db.transaction(async (tx) => {
      const entry = await clockIn(tx, actor, { operationId: op.id, employeeId: emp });
      await clockOut(tx, actor, { laborEntryId: entry.id, qtyGood: 6 });
    });
    expect((await mats(wo.id))["AL-PLATE-6x6"].issued).toBe(6);
  }, 60_000);

  it("asks before stock goes below zero, and posts when told to go ahead", async () => {
    const wo = await db.transaction(async (tx) => {
      const w = await createWorkOrder(tx, actor, { itemId: bracket, qty: 5 });
      await releaseWorkOrder(tx, actor, w.id);
      return w;
    });
    const have = await onHand(db, orgId, sku["AL-PLATE-6x6"], main);
    // Leave three plates on the shelf.
    const { moveStock } = await import("@/modules/inventory/service");
    await db.transaction((tx) => moveStock(tx, { orgId, itemId: sku["AL-PLATE-6x6"], locationId: main, qty: -(have - 3), type: "adjust", glEvent: "inventory.adjust_down" }));
    const op = await opAt(wo.id, 10);
    const entry = await db.transaction((tx) => clockIn(tx, actor, { operationId: op.id, employeeId: emp }));
    await expect(db.transaction((tx) => clockOut(tx, actor, { laborEntryId: entry.id, qtyGood: 5 }))).rejects.toBeInstanceOf(ShortStockError);
    // Nothing happened: the person is still clocked in and the plates are still there.
    expect(await onHand(db, orgId, sku["AL-PLATE-6x6"], main)).toBe(3);
    await db.transaction((tx) => clockOut(tx, actor, { laborEntryId: entry.id, qtyGood: 5, allowNegative: true }));
    expect(await onHand(db, orgId, sku["AL-PLATE-6x6"], main)).toBe(-2);
    await expect(db.transaction((tx) => issueMaterial(tx, actor, { workOrderId: wo.id, itemId: sku["SCR-M4-12"], qty: 1_000_000, locationId: main }))).rejects.toThrow(/below zero/);
  }, 60_000);
});

describe("the front line: PINs, devices, scanned codes", () => {
  it("keeps PINs short, numeric and different for each person", async () => {
    const { validPin, hashPin, setEmployeePin, employeeByPin, freePin } = await import("@/modules/frontline/service");
    expect(validPin("1234")).toBe(true);
    expect(validPin("123456")).toBe(true);
    expect(["123", "1234567", "12a4", ""].some(validPin)).toBe(false);
    expect(hashPin(orgId, "1234")).not.toBe(hashPin(crypto.randomUUID(), "1234"));
    // The samples come with PINs: Pat is 1111 at Northline.
    expect((await employeeByPin(db, orgId, "1111"))?.name).toBe("Pat Nguyen");
    expect(await employeeByPin(db, orgId, "0000")).toBeNull();
    const [grace] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.name, "Grace Kim")));
    await expect(db.transaction((tx) => setEmployeePin(tx, actor, grace.id, "1111"))).rejects.toThrow(/already has that PIN/);
    const made = await freePin(db, orgId);
    expect(validPin(made)).toBe(true);
    await db.transaction((tx) => setEmployeePin(tx, actor, grace.id, made));
    expect((await employeeByPin(db, orgId, made))?.id).toBe(grace.id);
  });

  it("signs devices and people with tokens that cannot be altered and run out", async () => {
    const { deviceToken, parseDeviceToken, personToken, parsePersonToken } = await import("@/modules/frontline/service");
    const d = crypto.randomUUID();
    const t = deviceToken(d, orgId);
    expect(parseDeviceToken(t)).toEqual({ deviceId: d, orgId });
    expect(parseDeviceToken(t.replace(orgId, crypto.randomUUID()))).toBeNull();
    expect(parseDeviceToken("v1.nonsense")).toBeNull();
    const e = crypto.randomUUID();
    const p = personToken(e, d, new Date(Date.now() + 60_000));
    expect(parsePersonToken(p)?.employeeId).toBe(e);
    expect(parsePersonToken(p, Date.now() + 120_000)).toBeNull();
    expect(parsePersonToken(p.replace(e, crypto.randomUUID()))).toBeNull();
  });

  it("sets a device up from a link that works once, and locks the PIN pad after five wrong tries", async () => {
    const { createDevice, redeemJoinCode, pinAttempt, revokeDevice, PIN_TRIES } = await import("@/modules/frontline/service");
    const d = await db.transaction((tx) => createDevice(tx, actor, { name: "Tablet by the saw", kind: "shared", locationId: main }));
    expect(d.joinCode).toBeTruthy();
    expect(d.enrolledAt).toBeNull();
    const joined = await db.transaction((tx) => redeemJoinCode(tx, d.joinCode!.toLowerCase()));
    expect(joined?.enrolledAt).toBeTruthy();
    expect(await db.transaction((tx) => redeemJoinCode(tx, d.joinCode!))).toBeNull();
    for (let i = 1; i < PIN_TRIES; i++) expect((await pinAttempt(db, d.id, false)).locked).toBe(false);
    expect((await pinAttempt(db, d.id, false)).locked).toBe(true);
    // An expired link does nothing.
    const late = await db.transaction((tx) => createDevice(tx, actor, { name: "Old link", kind: "personal" }));
    const { devices } = await import("@/lib/db/schema");
    await db
      .update(devices)
      .set({ joinExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(devices.id, late.id));
    expect(await db.transaction((tx) => redeemJoinCode(tx, late.joinCode!))).toBeNull();
    await db.transaction((tx) => revokeDevice(tx, actor, d.id));
  });

  it("opens the right record from a printed code, a document number, a product code or a shelf", async () => {
    const { resolveCode, shortPath } = await import("@/modules/frontline/resolve");
    const { workOrders, workOrderOperations, purchaseOrders, salesOrders, countSessions } = await import("@/lib/db/schema");
    const [wo] = await db
      .select()
      .from(workOrders)
      .where(and(eq(workOrders.orgId, orgId), eq(workOrders.status, "in_progress")))
      .limit(1);
    const [op] = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).limit(1);
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.orgId, orgId)).limit(1);
    const [so] = await db.select().from(salesOrders).where(eq(salesOrders.orgId, orgId)).limit(1);
    const [cc] = await db.select().from(countSessions).where(eq(countSessions.orgId, orgId)).limit(1);
    expect((await resolveCode(db, orgId, wo.number))?.go).toBe(`/go/wo/${wo.id}`);
    expect((await resolveCode(db, orgId, wo.number.toLowerCase()))?.id).toBe(wo.id);
    expect((await resolveCode(db, orgId, `https://kitwise.example.com${shortPath("wo", wo.number)}`))?.office).toBe(`/work-orders/${wo.id}`);
    expect((await resolveCode(db, orgId, shortPath("op", `${wo.number}.${op.seq}`)))?.go).toBe(`/go/op/${op.id}`);
    expect((await resolveCode(db, orgId, shortPath("op", op.id)))?.id).toBe(op.id);
    expect((await resolveCode(db, orgId, po.number))?.go).toBe(`/go/po/${po.id}`);
    expect((await resolveCode(db, orgId, so.number))?.go).toBe(`/go/ship/o/${so.id}`);
    expect((await resolveCode(db, orgId, cc.number))?.go).toBe(`/go/count/${cc.id}`);
    expect((await resolveCode(db, orgId, "scr-m4-12"))?.id).toBe(sku["SCR-M4-12"]);
    const lot = await resolveCode(db, orgId, shortPath("item", "SCR-M4-12", "H24-101"));
    expect(lot?.go).toBe(`/go/item/${sku["SCR-M4-12"]}?lot=H24-101`);
    expect((await resolveCode(db, orgId, "main"))?.go).toBe(`/go/location/${main}`);
    expect(await resolveCode(db, orgId, "NOT-A-THING")).toBeNull();
    // Another company's numbers open nothing here.
    const [other] = await db.select().from(orgs).where(eq(orgs.name, JOB_SHOP));
    const [theirs] = await db.select().from(salesOrders).where(eq(salesOrders.orgId, other.id)).limit(1);
    const hit = await resolveCode(db, orgId, theirs.number);
    expect(hit === null || hit.id !== theirs.id).toBe(true);
  });
});

describe("stock without a lot named", () => {
  it("leaves from what is kept without a lot first, then the oldest lot, and moves keep their lots", async () => {
    const { moveStock, transferStock } = await import("@/modules/inventory/service");
    const [it] = await db.insert(items).values({ orgId, sku: "TEST-LOTS", name: "Lot test", type: "buy", uom: "ea", trackLots: true }).returning();
    const [bin] = await db.insert(locations).values({ orgId, code: "TEST-BIN", name: "Test bin", type: "stock" }).returning();
    await db.transaction(async (tx) => {
      await moveStock(tx, { orgId, itemId: it.id, locationId: main, qty: 2, unitCost: 1, type: "receipt", lotNumber: null });
      await moveStock(tx, { orgId, itemId: it.id, locationId: main, qty: 5, unitCost: 1, type: "receipt", lotNumber: "OLD" });
    });
    await new Promise((r) => setTimeout(r, 10));
    await db.transaction((tx) => moveStock(tx, { orgId, itemId: it.id, locationId: main, qty: 5, unitCost: 1, type: "receipt", lotNumber: "NEW" }));
    const out = await db.transaction((tx) => moveStock(tx, { orgId, itemId: it.id, locationId: main, qty: -4, type: "ship" }));
    expect(out.txns.map((t) => [t.lotNumber, Number(t.qty)])).toEqual([
      [null, -2],
      ["OLD", -2],
    ]);
    await db.transaction((tx) => transferStock(tx, { orgId, itemId: it.id, fromLocationId: main, toLocationId: bin.id, qty: 5 }));
    const { itemStock } = await import("@/modules/frontline/work");
    const where = (await itemStock(db, orgId, it.id)).map((s) => `${s.code}:${s.lotNumber}:${s.qty}`).sort();
    expect(where).toEqual(["MAIN:NEW:3", "TEST-BIN:NEW:2", "TEST-BIN:OLD:3"]);
  });
});

describe("work in process and unbilled work", () => {
  it("traces every line on the WIP account to a job, so the jobs add up to the account", async () => {
    const { wipByJob, wipLedgerForJob } = await import("@/modules/reports/wip");
    const { balanceOfSubtype } = await import("@/modules/books/service");
    const all = await wipByJob(db, orgId, { all: true });
    const gl = await balanceOfSubtype(db, orgId, "wip");
    expect(all.total).toBeCloseTo(gl, 2);
    expect(all.notTied).toBeCloseTo(0, 2);
    const { workOrders } = await import("@/lib/db/schema");
    const status = new Map((await db.select({ id: workOrders.id, status: workOrders.status }).from(workOrders).where(eq(workOrders.orgId, orgId))).map((w) => [w.id, w.status]));
    for (const j of all.jobs) if (status.get(j.woId) === "complete") expect(Math.abs(j.balance)).toBeLessThan(0.01);
    const open = (await wipByJob(db, orgId)).jobs;
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((j) => j.balance > 0 && j.parts.material > 0)).toBe(true);
    const ledger = await wipLedgerForJob(db, orgId, open[0].woId);
    expect(ledger[ledger.length - 1].balance).toBeCloseTo(open[0].balance, 2);
  });

  it("lists unbilled hours and expenses by project, at cost and at what they bill", async () => {
    const { unbilledByProject, unbilledLedgerForProject } = await import("@/modules/reports/wip");
    const { listProjects } = await import("@/modules/projects/service");
    // A contractor's projects, beside the sample shops.
    const svc = await seedServices(db, await demoUsers(db));
    const rows = await unbilledByProject(db, svc.id);
    expect(rows.length).toBeGreaterThan(0);
    const projects = await listProjects(db, svc.id);
    for (const r of rows.filter((x) => x.billing === "tm")) {
      const p = projects.find((x) => x.p.id === r.projectId)!;
      expect(r.bill).toBeCloseTo(p.s.unbilled, 1);
      const l = await unbilledLedgerForProject(db, svc.id, r.projectId);
      expect(l!.rows.reduce((s, x) => s + x.bill, 0)).toBeCloseTo(r.bill, 1);
    }
  }, 120_000);
});

describe("issuing a job by hand", () => {
  it("leaves out the parts a backflush step issues as it reports", async () => {
    const { createWorkOrder, releaseWorkOrder, issueAllMaterials, backflushedMaterials } = await import("@/modules/production/service");
    const kit = sku["KIT-FRAME-MOUNT"];
    const wo = await db.transaction(async (tx) => {
      const w = await createWorkOrder(tx, actor, { itemId: kit, qty: 2 });
      await releaseWorkOrder(tx, actor, w.id);
      return w;
    });
    const automatic = await backflushedMaterials(db, wo.id);
    expect(automatic.size).toBe(3);
    await db.transaction((tx) => issueAllMaterials(tx, actor, wo.id, main));
    const m = await db
      .select({ m: workOrderMaterials, sku: items.sku })
      .from(workOrderMaterials)
      .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
      .where(eq(workOrderMaterials.workOrderId, wo.id));
    for (const x of m) {
      if (automatic.has(x.m.id)) expect(Number(x.m.qtyIssued)).toBe(0);
      expect(["SCR-M6-20", "NUT-M6", "WSH-M6"].includes(x.sku)).toBe(automatic.has(x.m.id));
    }
  }, 60_000);
});
