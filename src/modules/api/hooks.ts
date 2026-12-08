import { and, eq, lt } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db";
import { apiRequests, inboundEvents, webhookEndpoints, type WebhookEvent } from "@/lib/db/schema";
import { later } from "@/lib/later";
import { getIntegration } from "@/modules/integrations/service";
import { deliverDue, enqueueEvent } from "./webhooks";
import { invoiceOut, orderOut, paymentOut, receiptOut, shipmentOut } from "./serialize";

/**
 * What happens after an audited change, beyond the audit line: the company's
 * webhooks hear about the five events integrators asked for, and a connected
 * web shop gets new stock levels when stock or open orders moved. Both are
 * sent after the answer has gone back, so nobody waits on another system.
 */
const EVENTS: Record<string, WebhookEvent> = {
  "order.confirm": "order.confirmed",
  "shipment.ship": "shipment.shipped",
  "invoice.issue": "invoice.created",
  "po.receive": "receipt.created",
  "payment.record": "payment.received",
};

/** Changes after which what can be promised may differ. */
const STOCK = new Set(["shipment.ship", "shipment.delete", "po.receive", "wo.complete", "wo.issue", "count.post", "sale.post", "sale.void", "order.create", "order.confirm", "order.cancel", "order.delete", "invoice.credit", "inventory.adjust", "inventory.move", "shopify.order"]);

type Entry = { orgId: string; action: string; entityId?: string | null; data?: Record<string, unknown> };

export async function afterAudit(db: DbOrTx, entry: Entry) {
  const event = EVENTS[entry.action];
  if (event && entry.entityId) {
    const [any] = await db
      .select({ id: webhookEndpoints.id })
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.orgId, entry.orgId), eq(webhookEndpoints.active, true)))
      .limit(1);
    if (any) {
      const id = entry.entityId;
      const data =
        event === "order.confirmed"
          ? await orderOut(db, entry.orgId, id)
          : event === "shipment.shipped"
            ? await shipmentOut(db, entry.orgId, id)
            : event === "invoice.created"
              ? await invoiceOut(db, entry.orgId, id)
              : event === "receipt.created"
                ? await receiptOut(db, entry.orgId, String(entry.data?.receiptId ?? ""))
                : await paymentOut(db, entry.orgId, id);
      if (data && (await enqueueEvent(db, entry.orgId, event, data))) later(() => deliverSoon());
    }
  }
  if (STOCK.has(entry.action) && (await hasShop(db, entry.orgId))) {
    pendingStock.add(entry.orgId);
    later(syncPending);
  }
}

const shopCache = new Map<string, { yes: boolean; at: number }>();
async function hasShop(db: DbOrTx, orgId: string) {
  const hit = shopCache.get(orgId);
  if (hit && Date.now() - hit.at < 60_000) return hit.yes;
  const conn = await getIntegration<{ locationId?: string }>(db, orgId, "shopify");
  const yes = !!conn?.config.locationId;
  shopCache.set(orgId, { yes, at: Date.now() });
  return yes;
}

export function forgetShop(orgId: string) {
  shopCache.delete(orgId);
}

const pendingStock = new Set<string>();
async function syncPending() {
  const ids = [...pendingStock];
  pendingStock.clear();
  if (!ids.length) return;
  const { syncShopifyStock } = await import("@/modules/webshop/shopify");
  const db = await getDb();
  for (const orgId of ids) await syncShopifyStock(db, orgId);
}

async function deliverSoon() {
  const db = await getDb();
  await deliverDue(db, { limit: 25 });
}

let lastNudge = 0;
/** Retries that came due, sent when anyone uses the app; at most once a minute per server. */
export function nudgeDeliveries() {
  if (Date.now() - lastNudge < 60_000) return;
  lastNudge = Date.now();
  later(deliverSoon);
}

/** The morning's housekeeping: retries, stock to the shop, and logs older than they are useful. */
export async function seamsHousekeeping(db: DbOrTx) {
  const delivered = await deliverDue(db, { limit: 200 });
  const { syncShopifyStock } = await import("@/modules/webshop/shopify");
  const { integrations } = await import("@/lib/db/schema");
  const shops = await db.select({ orgId: integrations.orgId }).from(integrations).where(eq(integrations.kind, "shopify"));
  let synced = 0;
  for (const s of shops) {
    const r = await syncShopifyStock(db, s.orgId).catch(() => null);
    if (r) synced += r.sent;
  }
  await db.delete(apiRequests).where(lt(apiRequests.createdAt, new Date(Date.now() - 30 * 86_400_000)));
  await db.delete(inboundEvents).where(lt(inboundEvents.createdAt, new Date(Date.now() - 90 * 86_400_000)));
  return { webhooks: delivered, stockSent: synced };
}
