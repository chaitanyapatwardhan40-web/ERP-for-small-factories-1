import "server-only";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { attachments, customers, items, quoteLines, quotes } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { storeFile } from "./storage";
import { renderSampleDrawing, sampleDrawingKey, type SampleDrawing } from "./sample-drawing";

type Actor = { orgId: string; userId: string };
export type StoredUpload = { key: string; size: number; filename: string; mime: string };

const MAX_BYTES = 25 * 1024 * 1024;

/** An uploaded file put in storage; the record it belongs to is attached afterwards. */
export async function storeUpload(orgId: string, file: File): Promise<StoredUpload> {
  if (file.size > MAX_BYTES) throw new Error("Files are limited to 25 MB.");
  const mime = file.type || "application/octet-stream";
  const stored = await storeFile(orgId, file.name, Buffer.from(await file.arrayBuffer()), mime);
  return { ...stored, filename: file.name, mime };
}

/** A stored file attached to a record. A new revision of the same file name replaces the current one. */
export async function attachStored(db: DbOrTx, actor: Actor, entityType: string, entityId: string, f: StoredUpload, opts: { kind?: string; revision?: string; note?: string | null } = {}) {
  await db
    .update(attachments)
    .set({ current: false })
    .where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, entityType), eq(attachments.entityId, entityId), eq(attachments.filename, f.filename)));
  const [row] = await db
    .insert(attachments)
    .values({ orgId: actor.orgId, entityType, entityId, filename: f.filename, mime: f.mime, size: f.size, storageKey: f.key, revision: opts.revision || "A", kind: opts.kind || "document", note: opts.note ?? null, uploadedBy: actor.userId })
    .returning();
  await audit(db, { ...actor, action: "attachment.upload", entityType, entityId, data: { attachmentId: row.id, filename: f.filename } });
  return row;
}

export async function quoteLineOf(db: DbOrTx, orgId: string, lineId: string) {
  const [l] = await db.select().from(quoteLines).where(and(eq(quoteLines.id, lineId), eq(quoteLines.orgId, orgId)));
  if (!l) throw new Error("Quote line not found");
  return l;
}

/** What a sample drawing for a quote line shows: the customer's title block, the part number and revision, the material and the finish. */
export async function sampleDrawingFor(db: DbOrTx, line: typeof quoteLines.$inferSelect): Promise<SampleDrawing> {
  const [q] = await db.select({ customer: customers.name }).from(quotes).innerJoin(customers, eq(customers.id, quotes.customerId)).where(eq(quotes.id, line.quoteId));
  const [item] = line.itemId ? await db.select({ sku: items.sku, revision: items.revision }).from(items).where(eq(items.id, line.itemId)) : [];
  const outside = line.estimate?.steps.find((s) => s.vendorId || Number(s.outsideCost) > 0);
  return {
    company: q?.customer ?? "",
    partNo: line.partNo || item?.sku || `LINE-${line.lineNo}`,
    rev: line.revision || item?.revision || "A",
    title: line.description,
    material: (line.estimate?.material[0]?.description || "6061-T6 aluminum").toUpperCase(),
    finish: outside ? outside.name.toUpperCase() : null,
  };
}

/** A sample drawing attached to a quote line: drawn from the line itself, for trying the flow without a file to hand. */
export async function attachSampleDrawing(db: DbOrTx, actor: Actor, line: typeof quoteLines.$inferSelect) {
  const d = await sampleDrawingFor(db, line);
  const size = (await renderSampleDrawing(d)).length;
  return attachStored(db, actor, "quote-line", line.id, { key: sampleDrawingKey(d), size, filename: `${d.partNo}-${d.rev}.pdf`, mime: "application/pdf" }, { kind: "drawing", revision: d.rev });
}
