import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { fenced } from "@/lib/db/fence";
import { attachments, customers, documentReads, items, orgs, purchaseOrderLines, purchaseOrders, salesOrders, vendorItems, vendors, type AccountSubtype, type Address } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { nextNumber } from "@/lib/numbering";
import { normalizeName } from "@/lib/similar";
import { aiConfigured, AiError, type Fetch } from "@/lib/ai";
import { round4 } from "@/lib/money";
import { readFile, storeFile, type Stored } from "@/modules/documents/storage";
import { ownerOf } from "@/modules/integrations/service";
import { createBillFromPo, createExpenseBill } from "@/modules/purchasing/service";
import { createOrder, updateDraftOrder } from "@/modules/sales/service";
import { pdfLines, type Line } from "./pdf";
import { readFromLines } from "./text";
import { IMAGE_TYPES, readWithModel } from "./model";
import { matchBill, matchOrder, type BillProposal, type OrderProposal } from "./match";
import { EMPTY_DOC, type BillPo, type ReadDoc } from "./types";

/**
 * Reading a vendor's bill or a customer's PO into a proposal, and making the
 * bill or the draft order from it once a person has looked. The read keeps
 * the file, what was read, what it matched, and what it became.
 */
type Actor = { orgId: string; userId: string };
export type DocumentRead = typeof documentReads.$inferSelect;
export type ReadFile = { name: string; type: string; data: Buffer };

export class ReadError extends Error {}

export const MAX_BYTES = 15 * 1024 * 1024;
/** The model takes pictures up to about 5 MB; the page shrinks photos before sending them. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PAGES = 30;
export const DAILY_READS = 200;

export function mimeOf(file: { name: string; type: string }): string {
  const t = (file.type || "").toLowerCase();
  if (t === "application/pdf" || (IMAGE_TYPES as readonly string[]).includes(t)) return t;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return ({ pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" } as Record<string, string>)[ext] ?? t;
}

/** A PDF always; a photo only where the AI reader is set up. */
export function canRead(file: { name: string; type: string }): boolean {
  const mime = mimeOf(file);
  return mime === "application/pdf" || (aiConfigured() && (IMAGE_TYPES as readonly string[]).includes(mime));
}

async function hintsFor(db: DbOrTx, orgId: string, kind: "bill" | "order") {
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const table = kind === "bill" ? vendors : customers;
  const parties = await db.select({ name: table.name, email: table.email }).from(table).where(eq(table.orgId, orgId));
  const ourEmails = [org?.settings.company?.email, org?.settings.email?.fromEmail, org?.settings.email?.replyTo].filter((x): x is string => !!x);
  return { ourName: org?.settings.company?.legalName || org?.name || "", ourEmails, parties, kind };
}

export async function readDocument(
  db: DbOrTx,
  actor: Actor,
  input: { kind: "bill" | "order"; file: ReadFile; source?: "upload" | "portal"; orderId?: string | null; customerId?: string | null },
  deps: { fetchFn?: Fetch; store?: typeof storeFile } = {},
): Promise<{ read: DocumentRead; again: boolean }> {
  const { file, kind } = input;
  const mime = mimeOf(file);
  if (mime !== "application/pdf" && !(IMAGE_TYPES as readonly string[]).includes(mime)) throw new ReadError("Send a PDF or a photo (JPEG, PNG, WebP or GIF).");
  if (!file.data.length) throw new ReadError("The file is empty.");
  if (file.data.length > (mime === "application/pdf" ? MAX_BYTES : MAX_IMAGE_BYTES)) throw new ReadError(mime === "application/pdf" ? "PDFs up to 15 MB can be read." : "Photos up to 5 MB can be read.");
  const sha256 = createHash("sha256").update(file.data).digest("hex");
  const [again] = await db
    .select()
    .from(documentReads)
    .where(
      and(
        eq(documentReads.orgId, actor.orgId),
        eq(documentReads.sha256, sha256),
        eq(documentReads.kind, kind),
        inArray(documentReads.status, ["ready", "confirmed"]),
        // A PO sent through the portal is read for its own draft.
        input.orderId ? eq(documentReads.orderId, input.orderId) : isNull(documentReads.orderId),
      ),
    )
    .orderBy(desc(documentReads.createdAt))
    .limit(1);
  if (again) return { read: again, again: true };
  const since = new Date(Date.now() - 86_400_000);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(documentReads)
    .where(and(eq(documentReads.orgId, actor.orgId), gte(documentReads.createdAt, since)));
  if (n >= DAILY_READS) throw new ReadError(`${DAILY_READS} documents have been read in the last day; this one can be read tomorrow, or typed in now.`);

  const hints = await hintsFor(db, actor.orgId, kind);
  let lines: Line[] = [];
  let pages: number | null = null;
  let error: string | null = null;
  if (mime === "application/pdf") {
    try {
      const r = await pdfLines(new Uint8Array(file.data));
      pages = r.pages;
      lines = r.lines;
    } catch {
      throw new ReadError("This PDF could not be opened. Is it a PDF, and not protected by a password?");
    }
    if (pages > MAX_PAGES) throw new ReadError(`Documents up to ${MAX_PAGES} pages can be read.`);
  }
  let doc: ReadDoc | null = null;
  let reader: DocumentRead["reader"] = "none";
  let model: string | null = null;
  if (aiConfigured()) {
    try {
      const r = await readWithModel({ data: file.data, mime }, kind, hints.ourName, deps.fetchFn);
      doc = r.doc;
      model = r.model;
      reader = "model";
    } catch (e) {
      error = `The AI reader did not answer (${e instanceof AiError ? e.message : "an error"}); read from the PDF's text instead.`;
    }
  }
  if (!doc && lines.length) {
    const fromText = readFromLines(lines, hints);
    if (!fromText.unsure.includes("everything")) {
      doc = fromText;
      reader = "text";
    }
  }
  if (!doc) {
    doc = { ...EMPTY_DOC, lines: [], unsure: ["everything"] };
    const what = kind === "bill" ? "a bill" : "a purchase order";
    if (aiConfigured()) error = `${error?.replace(/; read from the PDF's text instead\.$/, ".") ?? "The AI reader did not answer."} Type the details in beside the document, or read it again later.`;
    else if (mime !== "application/pdf") error = "Photos are read by the AI reader, which is not set up on this site: type the details in beside the photo.";
    else if (!lines.length) error = "This PDF is a scan with no text in it. Scans and photos are read by the AI reader, which is not set up on this site: type the details in beside the document.";
    else error = `Nothing in this PDF's text looked like ${what}: type the details in beside the document.`;
  }
  const proposal = kind === "bill" ? await matchBill(db, actor.orgId, doc) : await matchOrder(db, actor.orgId, doc, input.customerId ?? null, input.orderId ?? null);
  const stored = await (deps.store ?? storeFile)(actor.orgId, file.name || `${kind}.pdf`, file.data, mime);
  const [read] = await db
    .insert(documentReads)
    .values({
      orgId: actor.orgId,
      kind,
      status: "ready",
      source: input.source ?? "upload",
      filename: (file.name || (kind === "bill" ? "bill.pdf" : "purchase-order.pdf")).slice(0, 200),
      mime,
      size: stored.size,
      sha256,
      storageKey: stored.key,
      pages,
      reader,
      model,
      extracted: doc as unknown as Record<string, unknown>,
      proposal: proposal as unknown as Record<string, unknown>,
      orderId: input.orderId ?? null,
      error,
      createdBy: actor.userId,
    })
    .returning();
  await audit(db, { ...actor, action: "document.read", entityType: "document_read", entityId: read.id, data: { kind, reader, filename: read.filename, lines: doc.lines.length } });
  return { read, again: false };
}

export async function loadRead(db: DbOrTx, orgId: string, id: string) {
  const [read] = await db.select().from(documentReads).where(and(eq(documentReads.id, id), eq(documentReads.orgId, orgId)));
  return read ?? null;
}

export const extractedOf = (read: DocumentRead) => read.extracted as unknown as ReadDoc;
export const billProposalOf = (read: DocumentRead) => read.proposal as unknown as BillProposal;
export const orderProposalOf = (read: DocumentRead) => read.proposal as unknown as OrderProposal;

async function openFor(db: DbOrTx, actor: Actor, readId: string, kind: "bill" | "order") {
  const read = await loadRead(db, actor.orgId, readId);
  if (!read || read.kind !== kind) throw new ReadError("That document is not here.");
  if (read.status === "confirmed") throw new ReadError(`This document has already been recorded.`);
  if (read.status === "discarded") throw new ReadError("This document was set aside. Read it again to use it.");
  return read;
}

async function attachTo(db: DbOrTx, actor: Actor, read: DocumentRead, entityType: string, entityId: string, kind: string) {
  await db.insert(attachments).values({ orgId: actor.orgId, entityType, entityId, filename: read.filename, mime: read.mime, size: read.size, storageKey: read.storageKey, kind, note: read.reader === "model" ? `Read by ${read.model}` : null, uploadedBy: actor.userId });
}

async function done(db: DbOrTx, actor: Actor, read: DocumentRead, resultType: string, resultId: string) {
  await db.update(documentReads).set({ status: "confirmed", resultType, resultId, confirmedBy: actor.userId, confirmedAt: new Date(), updatedAt: new Date() }).where(eq(documentReads.id, read.id));
  await audit(db, { ...actor, action: "document.confirm", entityType: "document_read", entityId: read.id, data: { resultType, resultId } });
}

export type ConfirmBillInput = {
  vendorId: string;
  poId: string | null;
  vendorRef: string | null;
  billDate: string;
  dueDate: string | null;
  lines: { poLineId: string | null; description: string; qty: number; unitCost: number }[];
  tax: number;
  freight: number;
  expenseSubtype?: AccountSubtype;
  notes?: string | null;
};

/** The person has looked: the bill is recorded as they left it, with the document attached. */
export async function confirmBillRead(db: DbOrTx, actor: Actor, readId: string, input: ConfirmBillInput) {
  const read = await openFor(db, actor, readId, "bill");
  const [vendor] = input.vendorId ? await db.select().from(vendors).where(and(eq(vendors.id, input.vendorId), eq(vendors.orgId, actor.orgId))) : [];
  if (!vendor) throw new ReadError("Pick the vendor.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.billDate)) throw new ReadError("Give the bill's date.");
  const lines = input.lines.filter((l) => l.qty > 0 && (l.poLineId || Math.abs(l.qty * l.unitCost) > 0.004));
  const notes = [input.notes, `Read from ${read.filename}.`].filter(Boolean).join("\n");
  let bill;
  if (input.poId) {
    const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, input.poId), eq(purchaseOrders.orgId, actor.orgId)));
    if (!po) throw new ReadError("That PO is not here.");
    if (po.vendorId !== vendor.id) throw new ReadError(`${po.number} is with another vendor.`);
    bill = await createBillFromPo(db, actor, {
      poId: po.id,
      billDate: input.billDate,
      dueDate: input.dueDate,
      vendorRef: input.vendorRef,
      tax: input.tax,
      freight: input.freight,
      notes,
      lines: lines.filter((l) => l.poLineId).map((l) => ({ poLineId: l.poLineId!, qty: l.qty, unitCost: l.unitCost })),
      extras: lines.filter((l) => !l.poLineId).map((l) => ({ description: l.description || "Charge on the bill", amount: round4(l.qty * l.unitCost), expenseSubtype: input.expenseSubtype })),
    });
  } else {
    const parts = [
      ...lines.map((l) => ({ description: l.description || "Bill line", qty: l.qty, unitCost: l.unitCost })),
      ...(input.tax > 0 ? [{ description: "Tax", qty: 1, unitCost: input.tax }] : []),
      ...(input.freight > 0 ? [{ description: "Freight", qty: 1, unitCost: input.freight }] : []),
    ];
    const amount = round4(parts.reduce((s, p) => s + p.qty * p.unitCost, 0));
    if (amount <= 0) throw new ReadError("The bill comes to nothing: check its lines.");
    bill = await createExpenseBill(db, actor, { vendorId: vendor.id, billDate: input.billDate, dueDate: input.dueDate, vendorRef: input.vendorRef, description: parts[0]?.description ?? "Bill", amount, expenseSubtype: input.expenseSubtype, notes, lines: parts });
  }
  await attachTo(db, actor, read, "bill", bill.id, "vendor-bill");
  await done(db, actor, read, "bill", bill.id);
  return bill;
}

export type ConfirmOrderInput = {
  customerId: string;
  customerPo: string | null;
  orderDate: string;
  requestedDate: string | null;
  lines: { itemId: string; qty: number; unitPrice: number | null; promisedDate?: string | null }[];
  notes?: string | null;
};

/** The person has looked: a draft order (or the portal's draft, filled in) with the PO attached. */
export async function confirmOrderRead(db: DbOrTx, actor: Actor, readId: string, input: ConfirmOrderInput) {
  const read = await openFor(db, actor, readId, "order");
  const doc = extractedOf(read);
  const blank = input.lines.findIndex((l) => !l.itemId && l.qty > 0);
  if (blank >= 0) throw new ReadError(`Line ${blank + 1} has no product: pick one, or take the line off.`);
  const lines = input.lines.filter((l) => l.itemId && l.qty > 0);
  if (!lines.length) throw new ReadError("Pick a product and a quantity for at least one line.");
  const internal = [`Read from ${read.filename}.`, doc.shipTo ? `Ship to on the PO: ${doc.shipTo}` : null, doc.notes ? `Notes on the PO: ${doc.notes}` : null].filter(Boolean).join("\n");
  let orderId: string;
  if (read.orderId) {
    const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, read.orderId), eq(salesOrders.orgId, actor.orgId)));
    if (!o) throw new ReadError("The portal's draft order is gone.");
    await updateDraftOrder(db, actor, o.id, {
      customerId: o.customerId,
      customerPo: input.customerPo ?? o.customerPo,
      orderDate: o.orderDate,
      requestedDate: input.requestedDate ?? o.requestedDate,
      notes: o.notes,
      internalNotes: [o.internalNotes, internal].filter(Boolean).join("\n"),
      shipVia: o.shipVia,
      freight: Number(o.freight),
      discountPct: Number(o.discountPct),
      termsDays: o.termsDays,
      salesRep: o.salesRep,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, promisedDate: l.promisedDate ?? null })),
    });
    orderId = o.id;
  } else {
    const [c] = input.customerId ? await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, input.customerId), eq(customers.orgId, actor.orgId))) : [];
    if (!c) throw new ReadError("Pick the customer.");
    const order = await createOrder(db, actor, {
      customerId: c.id,
      customerPo: input.customerPo,
      orderDate: input.orderDate,
      requestedDate: input.requestedDate,
      notes: input.notes ?? null,
      internalNotes: internal,
      source: "document",
      externalRef: input.customerPo ? `po:${input.customerPo}` : null,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, promisedDate: l.promisedDate ?? null })),
    });
    await attachTo(db, actor, read, "order", order.id, "customer-po");
    orderId = order.id;
  }
  await done(db, actor, read, "order", orderId);
  return { id: orderId };
}

export async function discardRead(db: DbOrTx, actor: Actor, readId: string) {
  const read = await loadRead(db, actor.orgId, readId);
  if (!read || read.status !== "ready") return;
  await db.update(documentReads).set({ status: "discarded", updatedAt: new Date() }).where(eq(documentReads.id, read.id));
  await audit(db, { ...actor, action: "document.discard", entityType: "document_read", entityId: read.id });
}

/** Documents read and waiting for a person, newest first. */
export async function waitingReads(db: DbOrTx, orgId: string, kind: "bill" | "order") {
  return db
    .select()
    .from(documentReads)
    .where(and(eq(documentReads.orgId, orgId), eq(documentReads.kind, kind), eq(documentReads.status, "ready")))
    .orderBy(desc(documentReads.createdAt))
    .limit(10);
}

/** Documents read and waiting, with who sent them and what they come to, for the list on the bills and orders pages. */
export async function waitingList(db: DbOrTx, orgId: string, kind: "bill" | "order") {
  const reads = await waitingReads(db, orgId, kind);
  const ids = reads.map((r) => (r.proposal as { vendorId?: string | null; customerId?: string | null })[kind === "bill" ? "vendorId" : "customerId"]).filter((x): x is string => !!x);
  const table = kind === "bill" ? vendors : customers;
  const names = ids.length ? await db.select({ id: table.id, name: table.name }).from(table).where(and(eq(table.orgId, orgId), inArray(table.id, ids))) : [];
  return reads.map((r) => {
    const doc = extractedOf(r);
    const id = (r.proposal as { vendorId?: string | null; customerId?: string | null })[kind === "bill" ? "vendorId" : "customerId"];
    return {
      id: r.id,
      filename: r.filename,
      createdAt: r.createdAt,
      source: r.source,
      reader: r.reader,
      party: names.find((n) => n.id === id)?.name ?? doc.partyName ?? null,
      number: doc.number,
      total: doc.total,
      lines: doc.lines.length,
    };
  });
}

/** The reading of a draft order's PO, the newest first. */
export async function readForOrder(db: DbOrTx, orgId: string, orderId: string) {
  const [read] = await db
    .select()
    .from(documentReads)
    .where(and(eq(documentReads.orgId, orgId), eq(documentReads.orderId, orderId), inArray(documentReads.status, ["ready", "confirmed"])))
    .orderBy(desc(documentReads.createdAt))
    .limit(1);
  return read ?? null;
}

/** The bytes of a stored file, wherever it is kept. */
export async function storedBytes(key: string): Promise<Buffer> {
  const f = await readFile(key);
  if (f.data) return f.data;
  const res = await fetch(f.redirect!);
  if (!res.ok) throw new ReadError("The file could not be fetched from storage.");
  return Buffer.from(await res.arrayBuffer());
}

/** The PO a customer attached to a draft order (through the portal), read now for that draft. */
export async function readAttachedPo(db: DbOrTx, actor: Actor, orderId: string, deps: { fetchFn?: Fetch; bytes?: (key: string) => Promise<Buffer> } = {}) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new ReadError("That order is not here.");
  if (o.status !== "draft") throw new ReadError(`${o.number} is ${o.status.replaceAll("_", " ")}: a PO is read into a draft order only.`);
  const [att] = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "order"), eq(attachments.entityId, o.id), eq(attachments.kind, "customer-po")))
    .orderBy(desc(attachments.createdAt))
    .limit(1);
  if (!att) throw new ReadError("No PO is attached to this order.");
  if (!canRead({ name: att.filename, type: att.mime })) throw new ReadError(aiConfigured() ? "Only PDFs and photos can be read." : "Only PDFs can be read on this site: photos need the AI reader.");
  const data = await (deps.bytes ?? storedBytes)(att.storageKey);
  return readDocument(db, actor, { kind: "order", file: { name: att.filename, type: att.mime, data }, source: "portal", orderId: o.id, customerId: o.customerId }, { fetchFn: deps.fetchFn, store: async () => ({ key: att.storageKey, size: att.size }) });
}

/**
 * A PO sent through the portal is read as soon as the customer has their
 * answer, so the office finds the draft order's lines proposed. Run inside the
 * fence, like the rest of what the portal does.
 */
export async function readPortalPo(db: Db, who: { orgId: string; customerId: string }, orderId: string, file: ReadFile, stored: Stored, deps: { fetchFn?: Fetch } = {}) {
  if (!canRead(file)) return null;
  const userId = await ownerOf(db, who.orgId);
  try {
    return await fenced(db, who.orgId, (tx) => readDocument(tx, { orgId: who.orgId, userId }, { kind: "order", file, source: "portal", orderId, customerId: who.customerId }, { fetchFn: deps.fetchFn, store: async () => stored }));
  } catch (e) {
    // A file that cannot be read stays as it came: attached, for the office to type in.
    if (e instanceof ReadError) return null;
    throw e;
  }
}

/** "12 Mill Road, Dayton, OH 45402" into an address; anything less tidy is left as text. */
export function addressFrom(text: string | null | undefined): Address | null {
  const parts = (text ?? "")
    .split(/\n|,/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const m = parts[parts.length - 1].match(/^(?:(.+?)\s+)?([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/);
  if (!m) return null;
  const city = m[1] ?? parts[parts.length - 2];
  const street = m[1] ? parts.slice(0, -1) : parts.slice(0, -2);
  if (!street.length || !city) return null;
  return { line1: street[0], line2: street.slice(1).join(", ") || undefined, city, state: m[2], postalCode: m[3], country: "US" };
}

/**
 * The sender is not on file: add them as a vendor (or customer) from what the
 * document says, and match the document again.
 */
export async function addPartyFromRead(db: DbOrTx, actor: Actor, readId: string): Promise<{ id: string; name: string; added: boolean }> {
  const read = await loadRead(db, actor.orgId, readId);
  if (!read || read.status !== "ready") throw new ReadError("That document is not waiting to be recorded.");
  const doc = extractedOf(read);
  const bill = read.kind === "bill";
  const name = doc.partyName?.trim();
  if (!name) throw new ReadError(`Who sent it was not read: add them under ${bill ? "Vendors" : "Customers"}, then pick them here.`);
  const table = bill ? vendors : customers;
  const same = (await db.select({ id: table.id, name: table.name }).from(table).where(eq(table.orgId, actor.orgId))).find((r) => normalizeName(r.name) === normalizeName(name));
  let party = same ? { ...same, added: false } : null;
  if (!party) {
    const address = addressFrom(doc.partyAddress);
    const notes = doc.partyAddress && !address ? `Address on their ${bill ? "bill" : "PO"}: ${doc.partyAddress}` : null;
    const code = await nextNumber(db, actor.orgId, bill ? "vendor" : "customer");
    const email = doc.partyEmail?.trim().toLowerCase() || null;
    const [row] = bill
      ? await db.insert(vendors).values({ orgId: actor.orgId, code, name, email, address, notes }).returning({ id: vendors.id, name: vendors.name })
      : await db.insert(customers).values({ orgId: actor.orgId, code, name, email, billingAddress: address, shippingAddress: addressFrom(doc.shipTo) ?? address, notes }).returning({ id: customers.id, name: customers.name });
    await audit(db, { ...actor, action: bill ? "vendor.create" : "customer.create", entityType: bill ? "vendor" : "customer", entityId: row.id, data: { from: "document", readId: read.id } });
    party = { ...row, added: true };
  }
  const proposal = bill ? await matchBill(db, actor.orgId, doc) : await matchOrder(db, actor.orgId, doc, null, read.orderId);
  // The name read is now on file; should it still not match (a near name), the new party is the one meant.
  if (bill && !(proposal as BillProposal).vendorId) Object.assign(proposal, { vendorId: party.id, vendorSure: true });
  if (!bill && !(proposal as OrderProposal).customerId) Object.assign(proposal, { customerId: party.id, customerSure: true });
  await db.update(documentReads).set({ proposal: proposal as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(documentReads.id, read.id));
  return party;
}

/** Every PO with something received (or, for services, ordered) and not billed, with those lines. */
export async function billablePos(db: DbOrTx, orgId: string): Promise<BillPo[]> {
  const l = purchaseOrderLines;
  const rows = await db
    .select({ po: purchaseOrders, l, sku: items.sku, part: vendorItems.vendorPartNo })
    .from(l)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, l.poId))
    .leftJoin(items, eq(items.id, l.itemId))
    .leftJoin(vendorItems, and(eq(vendorItems.itemId, l.itemId), eq(vendorItems.vendorId, purchaseOrders.vendorId)))
    .where(
      and(
        eq(l.orgId, orgId),
        notInArray(purchaseOrders.status, ["draft", "cancelled"]),
        inArray(l.lineType, ["item", "service"]),
        sql`(case when ${l.lineType} = 'item' then ${l.qtyReceived} - ${l.qtyBilled} else ${l.qty} - ${l.qtyBilled} end) > 0`,
      ),
    )
    .orderBy(desc(purchaseOrders.orderDate), asc(l.lineNo));
  const out = new Map<string, BillPo>();
  for (const r of rows) {
    const po = out.get(r.po.id) ?? { id: r.po.id, number: r.po.number, vendorId: r.po.vendorId, orderDate: r.po.orderDate, lines: [] };
    if (po.lines.some((x) => x.id === r.l.id)) continue;
    const item = r.l.lineType === "item";
    po.lines.push({
      id: r.l.id,
      lineNo: r.l.lineNo,
      code: r.sku,
      part: r.l.vendorPartNo ?? r.part,
      description: r.l.description,
      open: round4(item ? Number(r.l.qtyReceived) - Number(r.l.qtyBilled) : Number(r.l.qty) - Number(r.l.qtyBilled)),
      unitCost: Number(r.l.unitCost),
      item,
    });
    out.set(r.po.id, po);
  }
  return [...out.values()];
}
