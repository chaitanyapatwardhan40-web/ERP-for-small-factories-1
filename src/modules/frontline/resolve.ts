import { and, eq, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { countSessions, items, locations, projects, purchaseOrders, salesOrders, shipments, workOrderOperations, workOrders } from "@/lib/db/schema";

/**
 * What a scanned code names, and where it opens: on a front-line device the
 * /go screen with its action, in the office the record's page. Codes are the
 * short links printed as QR codes (/q/w/WO-00050), document numbers, product
 * codes or barcodes, and location codes, so a plain barcode scanner that
 * types what it reads works too.
 */
export type Resolved = { kind: string; id: string; label: string; go: string; office: string; lot?: string | null };

/** The letter in a short link for each kind of record. */
export const SHORT: Record<string, string> = { wo: "w", op: "o", po: "p", shipment: "s", order: "so", count: "c", project: "j", item: "i", location: "l" };
const KIND_OF = Object.fromEntries(Object.entries(SHORT).map(([k, v]) => [v, k]));

/** The path a QR code carries for a record: /q/<letter>/<number or code>. */
export function shortPath(kind: keyof typeof SHORT, key: string, lot?: string | null) {
  return `/q/${SHORT[kind]}/${encodeURIComponent(key)}${lot ? `?lot=${encodeURIComponent(lot)}` : ""}`;
}

/** Split a scanned value into a short-link kind and key, when it is one. */
export function parseShort(code: string): { kind: string; key: string; lot: string | null } | null {
  const m = code.match(/\/q\/([a-z]{1,2})\/([^?#\s]+)(?:\?lot=([^#\s]+))?/i);
  if (!m) return null;
  const kind = KIND_OF[m[1].toLowerCase()];
  if (!kind) return null;
  return { kind, key: decodeURIComponent(m[2]), lot: m[3] ? decodeURIComponent(m[3]) : null };
}

const PREFIXES: [RegExp, string][] = [
  [/^WO-\d+$/i, "wo"],
  [/^PO-\d+$/i, "po"],
  [/^SH-\d+$/i, "shipment"],
  [/^SO-\d+$/i, "order"],
  [/^CC-\d+$/i, "count"],
  [/^PRJ-\d+$/i, "project"],
];

export async function resolveCode(db: DbOrTx, orgId: string, raw: string): Promise<Resolved | null> {
  const code = raw.trim();
  if (!code) return null;
  const short = parseShort(code);
  if (short) return byKind(db, orgId, short.kind, short.key, short.lot);
  for (const [re, kind] of PREFIXES) if (re.test(code)) return byKind(db, orgId, kind, code.toUpperCase(), null);
  return (await byKind(db, orgId, "item", code, null)) ?? (await byKind(db, orgId, "location", code, null));
}

async function byKind(db: DbOrTx, orgId: string, kind: string, key: string, lot: string | null): Promise<Resolved | null> {
  switch (kind) {
    case "wo": {
      const [w] = await db
        .select({ id: workOrders.id, number: workOrders.number })
        .from(workOrders)
        .where(and(eq(workOrders.orgId, orgId), eq(workOrders.number, key.toUpperCase())));
      return w ? { kind, id: w.id, label: w.number, go: `/go/wo/${w.id}`, office: `/work-orders/${w.id}` } : null;
    }
    case "op": {
      // A step is WO-00050.20 (the job and the step's number) on a traveler, or its id.
      const step = key.match(/^(.+)\.(\d+)$/);
      if (!step && !/^[0-9a-f-]{36}$/i.test(key)) return null;
      const [o] = await db
        .select({ id: workOrderOperations.id, woId: workOrderOperations.workOrderId, name: workOrderOperations.name, number: workOrders.number })
        .from(workOrderOperations)
        .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
        .where(and(eq(workOrderOperations.orgId, orgId), step ? and(eq(workOrders.number, step[1].toUpperCase()), eq(workOrderOperations.seq, Number(step[2]))) : eq(workOrderOperations.id, key)));
      return o ? { kind, id: o.id, label: `${o.number} · ${o.name}`, go: `/go/op/${o.id}`, office: `/work-orders/${o.woId}` } : null;
    }
    case "po": {
      const [p] = await db
        .select({ id: purchaseOrders.id, number: purchaseOrders.number })
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.orgId, orgId), eq(purchaseOrders.number, key.toUpperCase())));
      return p ? { kind, id: p.id, label: p.number, go: `/go/po/${p.id}`, office: `/purchasing/${p.id}` } : null;
    }
    case "shipment": {
      const [s] = await db
        .select({ id: shipments.id, number: shipments.number })
        .from(shipments)
        .where(and(eq(shipments.orgId, orgId), eq(shipments.number, key.toUpperCase())));
      return s ? { kind, id: s.id, label: s.number, go: `/go/ship/s/${s.id}`, office: `/shipments/${s.id}` } : null;
    }
    case "order": {
      const [o] = await db
        .select({ id: salesOrders.id, number: salesOrders.number })
        .from(salesOrders)
        .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.number, key.toUpperCase())));
      return o ? { kind, id: o.id, label: o.number, go: `/go/ship/o/${o.id}`, office: `/orders/${o.id}` } : null;
    }
    case "count": {
      const [c] = await db
        .select({ id: countSessions.id, number: countSessions.number })
        .from(countSessions)
        .where(and(eq(countSessions.orgId, orgId), eq(countSessions.number, key.toUpperCase())));
      return c ? { kind, id: c.id, label: c.number, go: `/go/count/${c.id}`, office: `/inventory/counts/${c.id}` } : null;
    }
    case "project": {
      const [p] = await db
        .select({ id: projects.id, number: projects.number })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.number, key.toUpperCase())));
      return p ? { kind, id: p.id, label: p.number, go: `/go/project/${p.id}`, office: `/projects/${p.id}` } : null;
    }
    case "item": {
      const [i] = await db
        .select({ id: items.id, sku: items.sku })
        .from(items)
        .where(and(eq(items.orgId, orgId), or(sql`lower(${items.sku}) = lower(${key})`, eq(items.barcode, key))));
      if (!i) return null;
      const q = lot ? `?lot=${encodeURIComponent(lot)}` : "";
      return { kind, id: i.id, label: i.sku, go: `/go/item/${i.id}${q}`, office: `/items/${i.id}`, lot };
    }
    case "location": {
      const [l] = await db
        .select({ id: locations.id, code: locations.code })
        .from(locations)
        .where(and(eq(locations.orgId, orgId), sql`lower(${locations.code}) = lower(${key})`));
      return l ? { kind, id: l.id, label: l.code, go: `/go/location/${l.id}`, office: `/items/locations?l=${l.id}#${encodeURIComponent(l.code)}` } : null;
    }
  }
  return null;
}
