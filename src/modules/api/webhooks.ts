import { createHmac, randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, lte, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { webhookDeliveries, webhookEndpoints, WEBHOOK_EVENTS, type WebhookEvent } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { randomToken, seal, unseal } from "@/lib/secrets";

type Actor = { orgId: string; userId: string };
type Fetch = typeof fetch;

export class WebhookError extends Error {}

export const EVENT_WORDS: Record<WebhookEvent, string> = {
  "order.confirmed": "A sales order is confirmed",
  "shipment.shipped": "A shipment leaves",
  "invoice.created": "An invoice is issued",
  "receipt.created": "A delivery is received against a purchase order",
  "payment.received": "A customer payment is recorded",
};

/** Tries after the first, then the delivery is given up: 1 minute, 5, 30, 2 hours, 6, 12, 24. */
const BACKOFF_MINUTES = [1, 5, 30, 120, 360, 720, 1440];

export function checkWebhookUrl(raw: string) {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new WebhookError("Give the full address, starting https://");
  }
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(local && process.env.NODE_ENV !== "production")) throw new WebhookError("The address must start https:// so the events travel encrypted.");
  return u.toString();
}

export async function createEndpoint(db: DbOrTx, actor: Actor, input: { url: string; events: string[]; description?: string | null }) {
  const url = checkWebhookUrl(input.url);
  const events = input.events.filter((e): e is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (!events.length) throw new WebhookError("Pick at least one event to send.");
  const secret = `whsec_${randomToken(24)}`;
  const [row] = await db
    .insert(webhookEndpoints)
    .values({ orgId: actor.orgId, url, events, secretSealed: seal(secret), description: input.description?.trim() || null, createdBy: actor.userId })
    .returning();
  await audit(db, { ...actor, action: "api.webhook_create", entityType: "webhook_endpoint", entityId: row.id, data: { url, events } });
  return { row, secret };
}

export async function deleteEndpoint(db: DbOrTx, actor: Actor, id: string) {
  await db.delete(webhookEndpoints).where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.orgId, actor.orgId)));
  await audit(db, { ...actor, action: "api.webhook_delete", entityType: "webhook_endpoint", entityId: id });
}

export async function listEndpoints(db: DbOrTx, orgId: string) {
  return db.select().from(webhookEndpoints).where(eq(webhookEndpoints.orgId, orgId)).orderBy(asc(webhookEndpoints.createdAt));
}

export async function recentDeliveries(db: DbOrTx, orgId: string, limit = 20) {
  return db
    .select({ d: webhookDeliveries, url: webhookEndpoints.url })
    .from(webhookDeliveries)
    .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
    .where(eq(webhookDeliveries.orgId, orgId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(limit);
}

/** Queue an event for every endpoint that wants it. Called inside the change's own transaction, so a change undone sends nothing. */
export async function enqueueEvent(db: DbOrTx, orgId: string, type: WebhookEvent | "ping", data: Record<string, unknown>, onlyEndpointId?: string) {
  const endpoints = (await listEndpoints(db, orgId)).filter((e) => e.active && (onlyEndpointId ? e.id === onlyEndpointId : e.events.includes(type)));
  if (!endpoints.length) return 0;
  const eventId = randomUUID();
  const payload = { id: eventId, type, created_at: new Date().toISOString(), data };
  await db.insert(webhookDeliveries).values(endpoints.map((e) => ({ orgId, endpointId: e.id, eventId, eventType: type, payload, nextAttemptAt: new Date() })));
  return endpoints.length;
}

/**
 * Kitwise-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>"
 * keyed with the endpoint's secret>. The receiver recomputes it and refuses a
 * timestamp more than five minutes old.
 */
export function signWebhook(body: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** Send what is due. Each call sends at most `limit`, oldest first. */
export async function deliverDue(db: DbOrTx, opts: { orgId?: string; limit?: number } = {}, fetchFn: Fetch = fetch) {
  const due = await db
    .select({ d: webhookDeliveries, e: webhookEndpoints })
    .from(webhookDeliveries)
    .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
    .where(
      and(
        eq(webhookDeliveries.status, "pending"),
        or(isNull(webhookDeliveries.nextAttemptAt), lte(webhookDeliveries.nextAttemptAt, new Date())),
        opts.orgId ? eq(webhookDeliveries.orgId, opts.orgId) : undefined,
      ),
    )
    .orderBy(asc(webhookDeliveries.createdAt))
    .limit(opts.limit ?? 20);
  let delivered = 0;
  for (const { d, e } of due) {
    const secret = unseal(e.secretSealed);
    const body = JSON.stringify(d.payload);
    const attempts = d.attempts + 1;
    let code: number | null = null;
    let error: string | null = null;
    if (!secret) error = "The endpoint's secret can no longer be read; delete the endpoint and add it again.";
    else if (!e.active) error = "The endpoint is switched off.";
    else {
      try {
        const res = await fetchFn(e.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "Kitwise-Webhooks/1", "Kitwise-Event-Id": d.eventId, "Kitwise-Event-Type": d.eventType, "Kitwise-Signature": signWebhook(body, secret) },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        code = res.status;
        if (res.status < 200 || res.status >= 300) error = `Answered ${res.status}`;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    if (!error) {
      delivered++;
      await db.update(webhookDeliveries).set({ status: "delivered", attempts, responseCode: code, lastError: null, deliveredAt: new Date(), nextAttemptAt: null, updatedAt: new Date() }).where(eq(webhookDeliveries.id, d.id));
    } else {
      const wait = BACKOFF_MINUTES[attempts - 1];
      await db
        .update(webhookDeliveries)
        .set({ status: wait === undefined ? "failed" : "pending", attempts, responseCode: code, lastError: error.slice(0, 300), nextAttemptAt: wait === undefined ? null : new Date(Date.now() + wait * 60_000), updatedAt: new Date() })
        .where(eq(webhookDeliveries.id, d.id));
    }
  }
  return { tried: due.length, delivered };
}

/** A "ping" to one endpoint, sent at once: shows whether the receiver works and checks the signature. */
export async function sendTestEvent(db: DbOrTx, actor: Actor, endpointId: string, fetchFn: Fetch = fetch) {
  const n = await enqueueEvent(db, actor.orgId, "ping", { message: "A test from Kitwise. Check the signature and answer 200." }, endpointId);
  if (!n) throw new WebhookError("That endpoint is switched off or gone.");
  return deliverDue(db, { orgId: actor.orgId, limit: 5 }, fetchFn);
}

export async function setEndpointActive(db: DbOrTx, actor: Actor, id: string, active: boolean) {
  await db.update(webhookEndpoints).set({ active, updatedAt: new Date() }).where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.orgId, actor.orgId)));
}
