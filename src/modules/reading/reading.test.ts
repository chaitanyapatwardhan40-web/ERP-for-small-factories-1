import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { attachments, auditLog, customers, documentReads, items, purchaseOrderLines, salesOrderLines, salesOrders, users, vendorBillLines, vendors } from "@/lib/db/schema";
import { seedDemo } from "@/lib/db/seed";
import { demoUsers, seedWholesaler } from "@/lib/db/fixtures/older-trades";
import { pdfLines } from "./pdf";
import { readFromLines } from "./text";
import { renderDocPdf } from "./render";
import { sampleBill, sampleCustomerPo } from "./samples";
import { addPartyFromRead, addressFrom, billablePos, billProposalOf, confirmBillRead, confirmOrderRead, discardRead, extractedOf, orderProposalOf, readAttachedPo, readDocument, readForOrder, readPortalPo, ReadError } from "./service";
import { submitPortalPo } from "@/modules/portal/service";

/**
 * Checkpoint 8: a vendor's bill read into a matched bill, and a customer's PO
 * into a draft order, each after one look by a person.
 */
let db: Db;
let make = "";
let shop = "";
let trade = "";
let userId = "";
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const memStore = async (orgId: string, name: string, data: Buffer) => ({ key: `local:${orgId}/test-${name}`, size: data.length });

beforeAll(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  db = await createTestDb();
  await seedDemo(db);
  const byType = rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`));
  make = byType.find((o) => o.t === "manufacturer")!.id;
  shop = byType.find((o) => o.t === "machining")!.id;
  // A wholesaler beside the two shops: customers who reorder the same products, for reading their POs.
  trade = (await seedWholesaler(db, await demoUsers(db))).id;
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, "owner@kitwise.demo"));
  userId = u.id;
}, 600_000);

const file = (name: string, data: Uint8Array, type = "application/pdf") => ({ name, type, data: Buffer.from(data) });

describe("a vendor's bill", () => {
  it("is read from its PDF with no model, matched to the vendor, the PO and its lines, and the price difference is pointed out", async () => {
    const sample = (await sampleBill(db, shop))!;
    expect(sample).not.toBeNull();
    const { read, again } = await readDocument(db, { orgId: shop, userId }, { kind: "bill", file: file(sample.filename, sample.data) }, { store: memStore });
    expect(again).toBe(false);
    expect(read).toMatchObject({ reader: "text", status: "ready", pages: 1, error: null });
    const doc = extractedOf(read);
    const p = billProposalOf(read);
    expect(doc.number).toMatch(/^[A-Z]{1,3}-\d{5}$/);
    expect(p.vendorSure && p.poSure).toBe(true);
    const [po] = rows<{ number: string; vendor: string }>(await db.execute(sql`select po.number, v.name vendor from purchase_orders po join vendors v on v.id = po.vendor_id where po.id = ${p.poId}`));
    expect(doc.poNumber).toBe(po.number);
    expect(doc.partyName).toBe(po.vendor);
    expect(p.lines.length).toBe(doc.lines.length);
    expect(p.lines.every((l) => l.poLineId && l.how)).toBe(true);
    expect(p.lines[0].notes.join(" ")).toMatch(/each against .* on the PO: \+\$/);
    expect(p.lines.slice(1).every((l) => !l.notes.length)).toBe(true);
    expect(p.notes).toEqual([]);
    expect(Math.abs(p.sums.total - (doc.total ?? 0))).toBeLessThan(0.01);

    // The same file again is the same read.
    const twice = await readDocument(db, { orgId: shop, userId }, { kind: "bill", file: file(sample.filename, sample.data) }, { store: memStore });
    expect(twice).toMatchObject({ again: true, read: { id: read.id } });

    // Confirmed as proposed: one bill at the vendor's prices, the difference posted, the file attached.
    const before = rows<{ n: number }>(await db.execute(sql`select count(*)::int n from vendor_bills where org_id = ${shop}`))[0].n;
    const bill = await confirmBillRead(db, { orgId: shop, userId }, read.id, {
      vendorId: p.vendorId!,
      poId: p.poId,
      vendorRef: doc.number,
      billDate: doc.date!,
      dueDate: doc.dueDate,
      tax: doc.tax ?? 0,
      freight: doc.freight ?? 0,
      lines: p.lines.map((l) => ({ poLineId: l.poLineId, description: doc.lines[l.i].description, qty: l.qty, unitCost: l.unitCost })),
    });
    expect(rows<{ n: number }>(await db.execute(sql`select count(*)::int n from vendor_bills where org_id = ${shop}`))[0].n).toBe(before + 1);
    expect(Number(bill.total)).toBeCloseTo(doc.total!, 2);
    expect(bill.vendorRef).toBe(doc.number);
    const variance = p.lines.reduce((s, l) => s + l.qty * (l.unitCost - (l.poPrice ?? l.unitCost)), 0);
    const posted = rows<{ amt: number }>(await db.execute(sql`select coalesce(sum(jl.debit - jl.credit), 0)::float amt from journal_lines jl join journal_entries je on je.id = jl.entry_id join accounts a on a.id = jl.account_id where je.org_id = ${shop} and je.source_id = ${bill.id} and a.subtype = 'cogs'`))[0].amt;
    expect(posted).toBeCloseTo(variance + (doc.freight ?? 0), 2);
    const [att] = await db.select().from(attachments).where(and(eq(attachments.entityType, "bill"), eq(attachments.entityId, bill.id)));
    expect(att).toMatchObject({ kind: "vendor-bill", filename: sample.filename });
    const [after] = await db.select().from(documentReads).where(eq(documentReads.id, read.id));
    expect(after).toMatchObject({ status: "confirmed", resultType: "bill", resultId: bill.id });
    await expect(confirmBillRead(db, { orgId: shop, userId }, read.id, { vendorId: p.vendorId!, poId: null, vendorRef: null, billDate: doc.date!, dueDate: null, tax: 0, freight: 0, lines: [] })).rejects.toThrow(/already been recorded/);
    // Nothing is left to bill on those lines, so the next bill would say so.
    const left = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, p.poId!));
    expect(left.filter((l) => l.lineType === "item").every((l) => Number(l.qtyBilled) <= Number(l.qtyReceived))).toBe(true);
  }, 60_000);

  it("refuses to bill more than was received, and bills a vendor's invoice with no PO as an expense", async () => {
    const [v] = await db.select().from(vendors).where(eq(vendors.orgId, make)).limit(1);
    const data = await renderDocPdf({
      title: "INVOICE",
      from: { name: v.name, lines: [], email: v.email },
      to: { name: "Northline Kitting & Assembly", lines: [] },
      toLabel: "Bill to",
      meta: [
        ["Invoice No", "SVC-1188"],
        ["Invoice date", "Dec 1, 2026"],
      ],
      lines: [
        { description: "Machine service visit", qty: 1, unitPrice: 240 },
        { description: "Filter kit", qty: 2, unitPrice: 37.5 },
      ],
    });
    const { read } = await readDocument(db, { orgId: make, userId }, { kind: "bill", file: file("service.pdf", data) }, { store: memStore });
    const p = billProposalOf(read);
    expect(p.vendorId).toBe(v.id);
    expect(p.lines.every((l) => !l.poLineId && l.notes.length === 1)).toBe(true);
    const bill = await confirmBillRead(db, { orgId: make, userId }, read.id, {
      vendorId: v.id,
      poId: null,
      vendorRef: "SVC-1188",
      billDate: "2026-12-01",
      dueDate: null,
      tax: 0,
      freight: 0,
      expenseSubtype: "operating_expense",
      lines: p.lines.map((l) => ({ poLineId: null, description: extractedOf(read).lines[l.i].description, qty: l.qty, unitCost: l.unitCost })),
    });
    expect(Number(bill.total)).toBe(315);
    const lines = await db.select().from(vendorBillLines).where(eq(vendorBillLines.billId, bill.id));
    expect(lines.map((l) => l.description)).toEqual(["Machine service visit", "Filter kit"]);
    // Billing past what was received is refused with the numbers.
    const [open] = rows<{ id: string; po: string; vendor: string; open: number }>(
      await db.execute(sql`select l.id, l.po_id po, po.vendor_id vendor, (l.qty_received - l.qty_billed)::float open from purchase_order_lines l join purchase_orders po on po.id = l.po_id where l.org_id = ${make} and l.line_type = 'item' and l.qty_received > l.qty_billed limit 1`),
    );
    const sample = await renderDocPdf({ title: "INVOICE", from: { name: "Any", lines: [] }, to: { name: "Us", lines: [] }, toLabel: "Bill to", meta: [["Invoice No", "X-1"]], lines: [{ description: "Too many", qty: 1, unitPrice: 1 }] });
    const { read: r2 } = await readDocument(db, { orgId: make, userId }, { kind: "bill", file: file("too-many.pdf", sample) }, { store: memStore });
    await expect(
      confirmBillRead(db, { orgId: make, userId }, r2.id, { vendorId: open.vendor, poId: open.po, vendorRef: "X-1", billDate: "2026-12-01", dueDate: null, tax: 0, freight: 0, lines: [{ poLineId: open.id, description: "Too many", qty: open.open + 5, unitCost: 1 }] }),
    ).rejects.toThrow(/received and not billed/);
    await discardRead(db, { orgId: make, userId }, r2.id);
    const [gone] = await db.select().from(documentReads).where(eq(documentReads.id, r2.id));
    expect(gone.status).toBe("discarded");
  }, 60_000);

  it("reads a photo with the model, through a stand-in, and keeps the model's word for what it is unsure of", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    const calls: { body: Record<string, unknown> }[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ body });
      const answer = {
        partyName: "Midwest Steel Supply",
        partyEmail: null,
        partyAddress: null,
        number: "MS-5512",
        date: "2026-12-03",
        dueDate: "2027-01-02",
        neededBy: null,
        poNumber: null,
        terms: "Net 30",
        currency: "USD",
        shipTo: null,
        notes: null,
        lines: [{ partNo: null, description: "Steel plate 3/16 cut to size", qty: 4, unitPrice: 62.5, amount: 250, neededBy: null }],
        subtotal: 250,
        tax: 0,
        freight: 35,
        total: 285,
        unsure: ["lines.0.qty"],
      };
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: JSON.stringify(answer) }] }), { status: 200 });
    }) as typeof fetch;
    try {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
      const { read } = await readDocument(db, { orgId: make, userId }, { kind: "bill", file: { name: "photo.jpg", type: "image/jpeg", data: jpeg } }, { store: memStore, fetchFn: fakeFetch });
      expect(read).toMatchObject({ reader: "model", model: "claude-sonnet-5-5", mime: "image/jpeg" });
      const sent = calls[0].body as { model: string; messages: { content: { type: string; source?: { media_type: string } }[] }[]; output_config: { format: { type: string } } };
      expect(sent.model).toBe("claude-sonnet-5-5");
      expect(sent.output_config.format.type).toBe("json_schema");
      expect(sent.messages[0].content[0]).toMatchObject({ type: "image", source: { media_type: "image/jpeg" } });
      expect(extractedOf(read)).toMatchObject({ number: "MS-5512", freight: 35, unsure: ["lines.0.qty"] });
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it("turns away what it cannot read, and a photo with no model is kept for typing in beside it", async () => {
    await expect(readDocument(db, { orgId: make, userId }, { kind: "bill", file: { name: "a.docx", type: "application/msword", data: Buffer.from("x") } }, { store: memStore })).rejects.toThrow(ReadError);
    await expect(readDocument(db, { orgId: make, userId }, { kind: "bill", file: { name: "a.pdf", type: "application/pdf", data: Buffer.from("not a pdf") } }, { store: memStore })).rejects.toThrow(/could not be opened/);
    const { read } = await readDocument(db, { orgId: make, userId }, { kind: "bill", file: { name: "p.png", type: "image/png", data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]) } }, { store: memStore });
    expect(read).toMatchObject({ reader: "none", status: "ready" });
    expect(read.error).toMatch(/AI reader, which is not set up/);
  });
});

describe("a customer's purchase order", () => {
  it("becomes a draft order: the customer, products by code, by what they ordered before or by name, and their prices against ours", async () => {
    const sample = (await sampleCustomerPo(db, trade))!;
    const { read } = await readDocument(db, { orgId: trade, userId }, { kind: "order", file: file(sample.filename, sample.data) }, { store: memStore });
    const doc = extractedOf(read);
    const p = orderProposalOf(read);
    expect(read.reader).toBe("text");
    expect(p.customerSure).toBe(true);
    expect(doc.number).toMatch(/^[A-Z]{1,3}-\d{4}$/);
    expect(p.lines).toHaveLength(3);
    expect(p.lines.map((l) => l.how)).toEqual(["sku", "history", "sku"]);
    expect(p.lines[2].notes.join(" ")).toMatch(/Their price .* ours /);
    expect(p.lines.slice(0, 2).every((l) => !l.notes.length)).toBe(true);
    const order = await confirmOrderRead(db, { orgId: trade, userId }, read.id, {
      customerId: p.customerId!,
      customerPo: doc.number,
      orderDate: doc.date!,
      requestedDate: doc.neededBy,
      lines: p.lines.map((l) => ({ itemId: l.itemId!, qty: l.qty, unitPrice: l.price })),
    });
    const [o] = await db.select().from(salesOrders).where(eq(salesOrders.id, order.id));
    expect(o).toMatchObject({ status: "draft", source: "document", customerPo: doc.number, externalRef: `po:${doc.number}`, requestedDate: doc.neededBy });
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id));
    expect(lines.map((l) => Number(l.unitPrice))).toEqual(p.lines.map((l) => l.price));
    const [att] = await db.select().from(attachments).where(and(eq(attachments.entityType, "order"), eq(attachments.entityId, o.id)));
    expect(att.kind).toBe("customer-po");
    // The same PO number again is pointed out.
    const again = await renderDocPdf({ title: "PURCHASE ORDER", from: { name: (await db.select().from(customers).where(eq(customers.id, p.customerId!)))[0].name, lines: [] }, to: { name: "Tidewater", lines: [] }, toLabel: "Vendor", meta: [["PO Number", doc.number!]], lines: [{ description: "Anything", qty: 1, unitPrice: 1 }] });
    const { read: r2 } = await readDocument(db, { orgId: trade, userId }, { kind: "order", file: file("again.pdf", again) }, { store: memStore });
    expect(orderProposalOf(r2).duplicate).toMatchObject({ id: o.id });
  }, 60_000);

  it("fills the portal's draft when the PO came in through the portal", async () => {
    const sample = (await sampleCustomerPo(db, trade))!;
    const fromText = readFromLines((await pdfLines(sample.data)).lines, { kind: "order", ourName: "Tidewater Restaurant Supply" });
    const [c] = await db.select().from(customers).where(and(eq(customers.orgId, trade), eq(customers.name, fromText.partyName!)));
    const draft = await submitPortalPo(db, { orgId: trade, customerId: c.id, email: c.email ?? "buyer@example.com" }, { poNumber: "PORTAL-77", file: { name: "po.pdf", type: "application/pdf", data: Buffer.from(sample.data) } });
    const { read } = await readDocument(db, { orgId: trade, userId }, { kind: "order", file: file("po.pdf", sample.data), source: "portal", orderId: draft.id, customerId: c.id }, { store: memStore });
    const p = orderProposalOf(read);
    expect(p.customerId).toBe(c.id);
    await confirmOrderRead(db, { orgId: trade, userId }, read.id, { customerId: c.id, customerPo: "PORTAL-77", orderDate: "2026-12-08", requestedDate: null, lines: p.lines.map((l) => ({ itemId: l.itemId!, qty: l.qty, unitPrice: l.price })) });
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, draft.id));
    expect(lines).toHaveLength(3);
    const [o] = await db.select().from(salesOrders).where(eq(salesOrders.id, draft.id));
    expect(o).toMatchObject({ source: "portal", status: "draft" });
    expect(o.internalNotes).toMatch(/Read from po\.pdf/);
  }, 60_000);
});

describe("around the reading", () => {
  it("reads a PO sent through the portal straight away, and again from the order page, without taking its own draft for a duplicate", async () => {
    const [c] = await db.select().from(customers).where(eq(customers.orgId, trade)).limit(1);
    const stock = await db.select().from(items).where(and(eq(items.orgId, trade), eq(items.status, "active"))).limit(3);
    const sample = {
      data: await renderDocPdf({
        title: "PURCHASE ORDER",
        from: { name: c.name, lines: [] },
        to: { name: "Tidewater Restaurant Supply", lines: [] },
        toLabel: "Vendor",
        meta: [
          ["PO Number", "PT-5150"],
          ["Date", "Dec 4, 2026"],
        ],
        lines: stock.map((it) => ({ partNo: it.sku, description: it.name, qty: 6, unitPrice: Number(it.salesPrice) })),
      }),
    };
    const fromText = readFromLines((await pdfLines(sample.data)).lines, { kind: "order", ourName: "Tidewater Restaurant Supply" });
    expect(fromText.number).toBe("PT-5150");
    const draft = await submitPortalPo(db, { orgId: trade, customerId: c.id, email: "buyer@portal.example" }, { poNumber: "PT-5150", file: { name: "their-po.pdf", type: "application/pdf", data: Buffer.from(sample.data) } });
    expect(draft.stored.key).toMatch(/^local:/);
    const read = (await readPortalPo(db, { orgId: trade, customerId: c.id }, draft.id, { name: "their-po.pdf", type: "application/pdf", data: Buffer.from(sample.data) }, draft.stored))!;
    expect(read.read).toMatchObject({ source: "portal", orderId: draft.id, storageKey: draft.stored.key, status: "ready" });
    // The draft carries the same PO number, and is not a duplicate of itself.
    expect(orderProposalOf(read.read).duplicate).toBeNull();
    expect((await readForOrder(db, trade, draft.id))?.id).toBe(read.read.id);
    // A photo with no AI reader is not read at all.
    expect(await readPortalPo(db, { orgId: trade, customerId: c.id }, draft.id, { name: "po.jpg", type: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) }, draft.stored)).toBeNull();
    // From the order page: the same file, already read for this draft.
    const again = await readAttachedPo(db, { orgId: trade, userId }, draft.id, { bytes: async () => Buffer.from(sample.data) });
    expect(again).toMatchObject({ again: true, read: { id: read.read.id } });
    // A line with no product is not dropped quietly.
    const p = orderProposalOf(read.read);
    await expect(
      confirmOrderRead(db, { orgId: trade, userId }, read.read.id, { customerId: c.id, customerPo: "PT-5150", orderDate: "2026-12-08", requestedDate: null, lines: [...p.lines.map((l) => ({ itemId: l.itemId!, qty: l.qty, unitPrice: l.price })), { itemId: "", qty: 2, unitPrice: 5 }] }),
    ).rejects.toThrow(/Line 4 has no product/);
  }, 60_000);

  it("adds the sender as a vendor from the bill when they are not on file, and matches the bill again", async () => {
    const data = await renderDocPdf({
      title: "INVOICE",
      from: { name: "Harbor Pallet Works", lines: ["88 Dock Street", "Norfolk, VA 23510"], email: "ar@harborpallet.example" },
      to: { name: "Tidewater Restaurant Supply", lines: [] },
      toLabel: "Bill to",
      meta: [
        ["Invoice No", "HPW-301"],
        ["Invoice date", "Dec 2, 2026"],
      ],
      lines: [{ description: "Pallets, 48x40, heat treated", qty: 20, unitPrice: 14 }],
    });
    const { read } = await readDocument(db, { orgId: trade, userId }, { kind: "bill", file: file("hpw.pdf", data) }, { store: memStore });
    expect(billProposalOf(read).vendorId).toBeNull();
    expect(billProposalOf(read).notes.join(" ")).toMatch(/not a vendor on file/);
    const party = await addPartyFromRead(db, { orgId: trade, userId }, read.id);
    expect(party).toMatchObject({ name: "Harbor Pallet Works", added: true });
    const [v] = await db.select().from(vendors).where(eq(vendors.id, party.id));
    expect(v.email).toBe("ar@harborpallet.example");
    const [after] = await db.select().from(documentReads).where(eq(documentReads.id, read.id));
    expect(billProposalOf(after)).toMatchObject({ vendorId: party.id, vendorSure: true });
    const [log] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, party.id), eq(auditLog.action, "vendor.create")));
    expect(log.data).toMatchObject({ from: "document" });
    // A second time finds the vendor now on file instead of adding another.
    expect(await addPartyFromRead(db, { orgId: trade, userId }, read.id)).toMatchObject({ id: party.id, added: false });
  }, 60_000);

  it("reads an address on one line, and leaves an untidy one as text", () => {
    expect(addressFrom("88 Dock Street, Norfolk, VA 23510")).toEqual({ line1: "88 Dock Street", line2: undefined, city: "Norfolk", state: "VA", postalCode: "23510", country: "US" });
    expect(addressFrom("Unit 4, 12 Mill Road\nDayton OH 45402-1234")).toMatchObject({ line1: "Unit 4", line2: "12 Mill Road", city: "Dayton", state: "OH", postalCode: "45402-1234" });
    expect(addressFrom("Somewhere in Ohio")).toBeNull();
    expect(addressFrom(null)).toBeNull();
  });

  it("lists the POs with something to bill, and refuses one PO line twice on a bill", async () => {
    const pos = await billablePos(db, make);
    expect(pos.length).toBeGreaterThan(0);
    expect(pos.every((p) => p.lines.every((l) => l.open > 0))).toBe(true);
    const po = pos.find((p) => p.lines.some((l) => l.item && l.open >= 2))!;
    const line = po.lines.find((l) => l.item && l.open >= 2)!;
    const { createBillFromPo } = await import("@/modules/purchasing/service");
    await expect(
      createBillFromPo(db, { orgId: make, userId }, { poId: po.id, billDate: "2026-12-01", lines: [{ poLineId: line.id, qty: 1, unitCost: line.unitCost }, { poLineId: line.id, qty: 1, unitCost: line.unitCost }] }),
    ).rejects.toThrow(/on the bill twice/);
  }, 60_000);
});
