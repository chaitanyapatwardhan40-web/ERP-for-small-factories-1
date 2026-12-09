import { and, asc, eq, gte, ilike, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { getDb, type DbOrTx } from "@/lib/db";
import { customers, invoices, items, orgs, purchaseOrders, salesOrders, shipments, apiKeys } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { nextNumber } from "@/lib/numbering";
import { today } from "@/lib/money";
import { appUrl } from "@/lib/env";
import { ownerOf } from "@/modules/integrations/service";
import { confirmOrder, createOrder, SalesError } from "@/modules/sales/service";
import { findOrCreateWebCustomer } from "@/modules/webshop/service";
import { callsLastMinute, keyFor, logApiCall, RATE_PER_MINUTE } from "./keys";
import { customerOut, invoiceOut, itemsWithStock, orderOut, purchaseOrderOut, shipmentOut } from "./serialize";
import { nudgeDeliveries } from "./hooks";
import { openApiSpec } from "./openapi";
import { fenced } from "@/lib/db/fence";
import { accessFor } from "@/modules/billing/access";

/**
 * The REST API, version 1: /api/v1/<resource>. A company key in the
 * Authorization header; JSON in and out; lists page with limit and cursor;
 * every call logged; 120 calls a minute per key. Writes go through the same
 * services as the screens, so the books post and the audit log records them.
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

type Key = typeof apiKeys.$inferSelect;
type Ctx = { db: DbOrTx; key: Key; orgId: string; url: URL; req: Request };

const headers = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const fail = (status: number, code: string, message: string, details?: Record<string, unknown>, extra: Record<string, string> = {}) =>
  Response.json({ error: { code, message, ...(details ? { details } : {}) } }, { status, headers: { ...headers, ...extra } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function idOf(s: string | undefined) {
  if (!s || !UUID.test(s)) throw new ApiError(404, "not_found", "No such record.");
  return s;
}

// ---------------------------------------------------------------------------
// Lists: oldest first, limit 1 to 100 (50 unless asked), a cursor to go on.
// ---------------------------------------------------------------------------

type Pageable = { id: AnyPgColumn; createdAt: AnyPgColumn; updatedAt: AnyPgColumn };

function listParams(url: URL) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
  const cursor = url.searchParams.get("cursor");
  let after: { at: Date; id: string } | null = null;
  if (cursor) {
    const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
    if (!at || !id || !UUID.test(id) || Number.isNaN(new Date(at).getTime())) throw new ApiError(400, "bad_cursor", "That cursor is not one of ours; start without it.");
    after = { at: new Date(at), id };
  }
  const since = url.searchParams.get("updated_since");
  if (since && Number.isNaN(new Date(since).getTime())) throw new ApiError(400, "bad_date", "updated_since must be an ISO 8601 date or time.");
  return { limit, after, since: since ? new Date(since) : null };
}

function pageConds(t: Pageable, p: ReturnType<typeof listParams>): SQL[] {
  const conds: SQL[] = [];
  if (p.after) conds.push(sql`(${t.createdAt}, ${t.id}) > (${p.after.at.toISOString()}::timestamptz, ${p.after.id}::uuid)`);
  if (p.since) conds.push(gte(t.updatedAt, p.since));
  return conds;
}

function page<T extends { id: string; createdAt: Date }>(rows: T[], limit: number) {
  const more = rows.length > limit;
  const data = more ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  return { more, data, next: more && last ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString("base64url") : null };
}

const listBody = <T>(data: T[], p: { more: boolean; next: string | null }) => ({ object: "list", data, has_more: p.more, next_cursor: p.next });

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

const address = z
  .object({ line1: z.string().optional(), line2: z.string().optional(), city: z.string().optional(), state: z.string().optional(), postal_code: z.string().optional(), country: z.string().optional() })
  .transform((a) => ({ line1: a.line1, line2: a.line2, city: a.city, state: a.state, postalCode: a.postal_code, country: a.country }));

const customerBody = z.object({
  name: z.string().trim().min(1).max(200),
  code: z.string().trim().max(40).optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().max(60).optional(),
  terms_days: z.number().int().min(0).max(365).optional(),
  tax_exempt: z.boolean().optional(),
  billing_address: address.optional(),
  shipping_address: address.optional(),
});

const orderBody = z
  .object({
    customer_id: z.string().regex(UUID).optional(),
    customer: z.object({ email: z.string().email(), name: z.string().optional(), company: z.string().optional(), phone: z.string().optional(), address: address.optional() }).optional(),
    customer_po: z.string().trim().max(80).optional(),
    order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    requested_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    ship_to: address.optional(),
    notes: z.string().max(2000).optional(),
    freight: z.number().min(0).optional(),
    external_ref: z.string().trim().min(1).max(120).optional(),
    confirm: z.boolean().optional(),
    lines: z
      .array(z.object({ item_id: z.string().regex(UUID).optional(), sku: z.string().trim().optional(), qty: z.number().positive(), unit_price: z.number().min(0).optional(), description: z.string().max(300).optional() }))
      .min(1),
  })
  .refine((b) => b.customer_id || b.customer, { message: "Give customer_id, or customer with at least an email." });

async function readJson(req: Request) {
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(415, "json_only", "Send the body as JSON with Content-Type: application/json.");
  try {
    return await req.json();
  } catch {
    throw new ApiError(400, "bad_json", "The body is not valid JSON.");
  }
}

function needWrite(key: Key) {
  if (key.access !== "write") throw new ApiError(403, "read_only_key", "This key can read but not write. Make a write key in Settings → API and webhooks.");
}

async function actorFor(db: DbOrTx, key: Key) {
  return { orgId: key.orgId, userId: key.createdBy ?? (await ownerOf(db, key.orgId)) };
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

async function customersRoute(c: Ctx, method: string, rest: string[]) {
  if (!rest.length && method === "GET") {
    const p = listParams(c.url);
    const q = c.url.searchParams.get("q");
    const email = c.url.searchParams.get("email");
    const rows = await c.db
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.orgId, c.orgId),
          ...pageConds(customers, p),
          q ? or(ilike(customers.name, `%${q}%`), ilike(customers.code, `%${q}%`)) : undefined,
          email ? sql`lower(${customers.email}) = ${email.toLowerCase()}` : undefined,
        ),
      )
      .orderBy(asc(customers.createdAt), asc(customers.id))
      .limit(p.limit + 1);
    const pg = page(rows, p.limit);
    return json(listBody(pg.data.map(customerOut), pg));
  }
  if (!rest.length && method === "POST") {
    needWrite(c.key);
    const b = customerBody.parse(await readJson(c.req));
    if (b.email) {
      const [same] = await c.db
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.orgId, c.orgId), sql`lower(${customers.email}) = ${b.email.toLowerCase()}`));
      if (same) throw new ApiError(409, "customer_exists", "A customer with that email exists.", { id: same.id });
    }
    const actor = await actorFor(c.db, c.key);
    const [org] = await c.db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, c.orgId));
    const [row] = await c.db
      .insert(customers)
      .values({
        orgId: c.orgId,
        code: b.code || (await nextNumber(c.db, c.orgId, "customer")),
        name: b.name,
        email: b.email ?? null,
        phone: b.phone ?? null,
        termsDays: b.terms_days ?? org?.settings.defaultTermsDays ?? 30,
        taxExempt: b.tax_exempt ?? false,
        billingAddress: b.billing_address ?? null,
        shippingAddress: b.shipping_address ?? b.billing_address ?? null,
      })
      .returning();
    await audit(c.db, { ...actor, action: "customer.create", entityType: "customer", entityId: row.id, data: { via: "api" } });
    return json(customerOut(row), 201);
  }
  const id = idOf(rest[0]);
  const [row] = await c.db.select().from(customers).where(and(eq(customers.id, id), eq(customers.orgId, c.orgId)));
  if (!row) throw new ApiError(404, "not_found", "No such customer.");
  if (rest.length === 1 && method === "GET") return json(customerOut(row));
  if (rest.length === 1 && method === "PATCH") {
    needWrite(c.key);
    const b = customerBody.partial().extend({ active: z.boolean().optional() }).parse(await readJson(c.req));
    const actor = await actorFor(c.db, c.key);
    const [updated] = await c.db
      .update(customers)
      .set({
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.email !== undefined ? { email: b.email } : {}),
        ...(b.phone !== undefined ? { phone: b.phone } : {}),
        ...(b.terms_days !== undefined ? { termsDays: b.terms_days } : {}),
        ...(b.tax_exempt !== undefined ? { taxExempt: b.tax_exempt } : {}),
        ...(b.billing_address !== undefined ? { billingAddress: b.billing_address } : {}),
        ...(b.shipping_address !== undefined ? { shippingAddress: b.shipping_address } : {}),
        ...(b.active !== undefined ? { active: b.active } : {}),
        updatedAt: new Date(),
      })
      .where(eq(customers.id, id))
      .returning();
    await audit(c.db, { ...actor, action: "customer.update", entityType: "customer", entityId: id, data: { via: "api", fields: Object.keys(b) } });
    return json(customerOut(updated));
  }
  throw new ApiError(405, "method_not_allowed", `${method} is not used here.`);
}

async function itemsRoute(c: Ctx, method: string, rest: string[]) {
  if (method !== "GET") throw new ApiError(405, "method_not_allowed", "Items are read through the API; change them in Kitwise.");
  if (!rest.length) {
    const p = listParams(c.url);
    const q = c.url.searchParams.get("q");
    const sku = c.url.searchParams.get("sku");
    const online = c.url.searchParams.get("sold_online");
    const rows = await c.db
      .select()
      .from(items)
      .where(
        and(
          eq(items.orgId, c.orgId),
          ...pageConds(items, p),
          q ? or(ilike(items.name, `%${q}%`), ilike(items.sku, `%${q}%`)) : undefined,
          sku ? sql`lower(${items.sku}) = ${sku.toLowerCase()}` : undefined,
          online === "true" ? eq(items.soldOnline, true) : undefined,
        ),
      )
      .orderBy(asc(items.createdAt), asc(items.id))
      .limit(p.limit + 1);
    const pg = page(rows, p.limit);
    return json(listBody(await itemsWithStock(c.db, c.orgId, pg.data), pg));
  }
  const id = idOf(rest[0]);
  const [row] = await c.db.select().from(items).where(and(eq(items.id, id), eq(items.orgId, c.orgId)));
  if (!row) throw new ApiError(404, "not_found", "No such item.");
  return json((await itemsWithStock(c.db, c.orgId, [row]))[0]);
}

async function stockRoute(c: Ctx, method: string) {
  if (method !== "GET") throw new ApiError(405, "method_not_allowed", "Stock is read here; move it in Kitwise.");
  const sku = c.url.searchParams.get("sku");
  const itemId = c.url.searchParams.get("item_id");
  const p = listParams(c.url);
  const rows = await c.db
    .select()
    .from(items)
    .where(and(eq(items.orgId, c.orgId), ...pageConds(items, p), sku ? sql`lower(${items.sku}) = ${sku.toLowerCase()}` : undefined, itemId ? eq(items.id, idOf(itemId)) : undefined, eq(items.status, "active")))
    .orderBy(asc(items.createdAt), asc(items.id))
    .limit(p.limit + 1);
  const pg = page(rows, p.limit);
  const out = await itemsWithStock(c.db, c.orgId, pg.data);
  return json(listBody(out.map((i) => ({ object: "stock", item_id: i.id, sku: i.sku, on_hand: i.on_hand, available: i.available })), pg));
}

async function ordersRoute(c: Ctx, method: string, rest: string[]) {
  if (!rest.length && method === "GET") {
    const p = listParams(c.url);
    const status = c.url.searchParams.get("status");
    const customerId = c.url.searchParams.get("customer_id");
    const rows = await c.db
      .select({ id: salesOrders.id, createdAt: salesOrders.createdAt })
      .from(salesOrders)
      .where(
        and(
          eq(salesOrders.orgId, c.orgId),
          ...pageConds(salesOrders, p),
          status ? sql`${salesOrders.status} = ${status}` : undefined,
          customerId ? eq(salesOrders.customerId, idOf(customerId)) : undefined,
          c.url.searchParams.get("external_ref") ? eq(salesOrders.externalRef, c.url.searchParams.get("external_ref")!) : undefined,
        ),
      )
      .orderBy(asc(salesOrders.createdAt), asc(salesOrders.id))
      .limit(p.limit + 1);
    const pg = page(rows, p.limit);
    const data = [];
    for (const r of pg.data) data.push(await orderOut(c.db, c.orgId, r.id));
    return json(listBody(data, pg));
  }
  if (!rest.length && method === "POST") {
    needWrite(c.key);
    const b = orderBody.parse(await readJson(c.req));
    if (b.external_ref) {
      const [same] = await c.db
        .select({ id: salesOrders.id })
        .from(salesOrders)
        .where(and(eq(salesOrders.orgId, c.orgId), eq(salesOrders.source, "api"), eq(salesOrders.externalRef, b.external_ref)));
      if (same) return json(await orderOut(c.db, c.orgId, same.id), 200);
    }
    const actor = await actorFor(c.db, c.key);
    let customerId = b.customer_id;
    if (customerId) {
      const [cu] = await c.db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), eq(customers.orgId, c.orgId)));
      if (!cu) throw new ApiError(422, "unknown_customer", "No customer with that customer_id.");
    } else {
      const who = b.customer!;
      customerId = (await findOrCreateWebCustomer(c.db, actor, { email: who.email, name: who.name, company: who.company, phone: who.phone, address: who.address })).customer.id;
    }
    const ours = await c.db.select({ id: items.id, sku: items.sku }).from(items).where(eq(items.orgId, c.orgId));
    const lines = b.lines.map((l, i) => {
      const item = l.item_id ? ours.find((o) => o.id === l.item_id) : ours.find((o) => l.sku && o.sku.toLowerCase() === l.sku.toLowerCase());
      if (!item) throw new ApiError(422, "unknown_item", `Line ${i + 1}: no item with that ${l.item_id ? "item_id" : "sku"}.`);
      return { itemId: item.id, qty: l.qty, unitPrice: l.unit_price ?? null, description: l.description ?? null };
    });
    const order = await createOrder(c.db, actor, {
      customerId,
      customerPo: b.customer_po ?? null,
      orderDate: b.order_date ?? today(),
      requestedDate: b.requested_date ?? null,
      shipTo: b.ship_to ?? null,
      notes: b.notes ?? null,
      freight: b.freight ?? 0,
      lines,
      source: "api",
      externalRef: b.external_ref ?? null,
    });
    let warning: string | undefined;
    if (b.confirm) {
      try {
        await c.db.transaction((tx) => confirmOrder(tx, actor, order.id));
      } catch (e) {
        if (!(e instanceof SalesError)) throw e;
        warning = `Created but not confirmed: ${e.message}`;
      }
    }
    return json({ ...(await orderOut(c.db, c.orgId, order.id)), ...(warning ? { warning } : {}) }, 201);
  }
  const id = idOf(rest[0]);
  if (rest.length === 1 && method === "GET") {
    const o = await orderOut(c.db, c.orgId, id);
    if (!o) throw new ApiError(404, "not_found", "No such order.");
    return json(o);
  }
  if (rest.length === 2 && rest[1] === "confirm" && method === "POST") {
    needWrite(c.key);
    const actor = await actorFor(c.db, c.key);
    await c.db.transaction((tx) => confirmOrder(tx, actor, id));
    return json(await orderOut(c.db, c.orgId, id));
  }
  throw new ApiError(405, "method_not_allowed", `${method} is not used here.`);
}

/** A read-only list or record: the page of ids comes from the resource, each record from its serializer. */
async function readOnly(c: Ctx, method: string, rest: string[], ids: (p: ReturnType<typeof listParams>) => Promise<{ id: string; createdAt: Date }[]>, one: (db: DbOrTx, orgId: string, id: string) => Promise<unknown>) {
  if (method !== "GET") throw new ApiError(405, "method_not_allowed", "This is read through the API.");
  if (!rest.length) {
    const p = listParams(c.url);
    const pg = page(await ids(p), p.limit);
    const data = [];
    for (const r of pg.data) data.push(await one(c.db, c.orgId, r.id));
    return json(listBody(data, pg));
  }
  const found = await one(c.db, c.orgId, idOf(rest[0]));
  if (!found) throw new ApiError(404, "not_found", "No such record.");
  return json(found);
}

async function route(c: Ctx, method: string, segs: string[]): Promise<Response> {
  const [resource, ...rest] = segs;
  switch (resource) {
    case undefined: {
      const [org] = await c.db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, c.orgId));
      return json({ object: "api", version: "v1", company: org?.name, key: c.key.prefix, access: c.key.access, docs: `${appUrl()}/developers` });
    }
    case "customers":
      return customersRoute(c, method, rest);
    case "items":
      return itemsRoute(c, method, rest);
    case "stock":
      return stockRoute(c, method);
    case "orders":
      return ordersRoute(c, method, rest);
    case "shipments": {
      const u = c.url.searchParams;
      return readOnly(
        c,
        method,
        rest,
        (p) =>
          c.db
            .select({ id: shipments.id, createdAt: shipments.createdAt })
            .from(shipments)
            .where(and(eq(shipments.orgId, c.orgId), ...pageConds(shipments, p), u.get("order_id") ? eq(shipments.orderId, idOf(u.get("order_id")!)) : undefined, u.get("status") ? sql`${shipments.status} = ${u.get("status")}` : undefined))
            .orderBy(asc(shipments.createdAt), asc(shipments.id))
            .limit(p.limit + 1),
        shipmentOut,
      );
    }
    case "invoices": {
      const u = c.url.searchParams;
      return readOnly(
        c,
        method,
        rest,
        (p) =>
          c.db
            .select({ id: invoices.id, createdAt: invoices.createdAt })
            .from(invoices)
            .where(and(eq(invoices.orgId, c.orgId), ...pageConds(invoices, p), u.get("customer_id") ? eq(invoices.customerId, idOf(u.get("customer_id")!)) : undefined, u.get("status") ? sql`${invoices.status} = ${u.get("status")}` : undefined))
            .orderBy(asc(invoices.createdAt), asc(invoices.id))
            .limit(p.limit + 1),
        invoiceOut,
      );
    }
    case "purchase-orders": {
      const u = c.url.searchParams;
      return readOnly(
        c,
        method,
        rest,
        (p) =>
          c.db
            .select({ id: purchaseOrders.id, createdAt: purchaseOrders.createdAt })
            .from(purchaseOrders)
            .where(and(eq(purchaseOrders.orgId, c.orgId), ...pageConds(purchaseOrders, p), u.get("status") ? sql`${purchaseOrders.status} = ${u.get("status")}` : undefined))
            .orderBy(asc(purchaseOrders.createdAt), asc(purchaseOrders.id))
            .limit(p.limit + 1),
        purchaseOrderOut,
      );
    }
    default:
      throw new ApiError(404, "not_found", `No resource "${resource}". See ${appUrl()}/developers.`);
  }
}

/** Our own errors (a customer on hold, stock below zero, a locked period) are refusals the caller can read; anything else is ours. */
function isRefusal(e: unknown) {
  if (!(e instanceof Error) || e.constructor === Error) return e instanceof SalesError;
  return ![TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError].some((t) => e instanceof t);
}

export async function handleApi(req: Request, method: string, segs: string[], given?: DbOrTx): Promise<Response> {
  const started = Date.now();
  if (method === "GET" && segs.length === 1 && segs[0] === "openapi.json") return Response.json(openApiSpec(appUrl()), { headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" } });
  const db = given ?? (await getDb());
  const key = await keyFor(db, req.headers.get("authorization"));
  if (!key) return fail(401, "unauthorized", "Send a key as Authorization: Bearer kw_live_… Keys are made in Settings → API and webhooks.");
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/v1/, "") || "/";
  const log = (status: number) => logApiCall(db, { orgId: key.orgId, keyId: key.id, method, path: `${path}${url.search}`, status, ms: Date.now() - started, lastUsedAt: key.lastUsedAt }).catch(() => null);
  if ((await callsLastMinute(db, key.id)) >= RATE_PER_MINUTE) {
    await log(429);
    return fail(429, "rate_limited", `This key has made ${RATE_PER_MINUTE} calls in the last minute. Wait a minute and go on.`, undefined, { "Retry-After": "60" });
  }
  // A company whose trial or payments stopped can still be read, not changed.
  if (method !== "GET" && (await accessFor(db, key.orgId)).state === "locked") {
    await log(403);
    return fail(403, "read_only", "This company is read-only until its owner chooses a version in Settings → Billing. Reading still works.");
  }
  let res: Response;
  try {
    // Under the database fence: whatever a route asks for, only this company's rows come back or go in.
    res = await fenced(db, key.orgId, (tx) => route({ db: tx, key, orgId: key.orgId, url, req }, method, segs));
  } catch (e) {
    if (e instanceof ApiError) res = fail(e.status, e.code, e.message, e.details);
    else if (e instanceof z.ZodError) res = fail(422, "invalid", e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    else if (e instanceof Error && /duplicate key/i.test(e.message)) res = fail(409, "conflict", "That would make a second record with the same code or reference.");
    else if (isRefusal(e)) res = fail(422, "refused", (e as Error).message);
    else {
      console.error("API error", e);
      res = fail(500, "server_error", "Something went wrong on our side. Nothing was changed unless the answer says so.");
    }
  }
  await log(res.status);
  nudgeDeliveries();
  return res;
}

