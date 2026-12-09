import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { views, type VIEW_SCHEDULES } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { exportRows, type Export } from "@/modules/reports/export";
import type { Summary } from "@/modules/reports/summary";

type Actor = { orgId: string; userId: string };
export type Schedule = (typeof VIEW_SCHEDULES)[number];

/** The list screen each export kind belongs to. */
export const LIST_PATHS: Record<string, string> = {
  orders: "/orders",
  quotes: "/quotes",
  "purchase-orders": "/purchasing",
  "work-orders": "/work-orders",
  customers: "/customers",
  vendors: "/vendors",
  items: "/items",
  inventory: "/inventory",
  invoices: "/invoices",
  bills: "/bills",
  journal: "/books",
  summary: "/summary",
};

export const KIND_LABELS: Record<string, string> = {
  orders: "Sales orders",
  quotes: "Quotes",
  "purchase-orders": "Purchase orders",
  "work-orders": "Work orders",
  customers: "Customers",
  vendors: "Vendors",
  items: "Items",
  inventory: "Inventory",
  invoices: "Invoices",
  bills: "Vendor bills",
  journal: "Journal",
  summary: "Number questions",
};

/** The address that opens a saved view: its list with its filters in the query string. */
export function viewHref(v: { kind: string; params: Record<string, string> }): string {
  const base = LIST_PATHS[v.kind] ?? "/";
  const q = new URLSearchParams();
  for (const [k, val] of Object.entries(v.params)) if (val) q.set(k, val);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

/** Filters worth keeping: anything in the query string but paging. */
export function cleanParams(params: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v && k !== "page" && k !== "kind") out[k] = v;
  return out;
}

export async function saveView(
  db: DbOrTx,
  actor: Actor,
  input: {
    name: string;
    kind: string;
    params: Record<string, string>;
    pinned?: boolean;
  },
) {
  if (!(input.kind in LIST_PATHS)) throw new Error("That list cannot be saved as a view.");
  const name = input.name.trim();
  if (!name) throw new Error("Give the view a name.");
  const [existing] = await db
    .select()
    .from(views)
    .where(and(eq(views.orgId, actor.orgId), eq(views.kind, input.kind), eq(views.name, name)));
  if (existing) {
    await db.update(views).set({ params: input.params, updatedAt: new Date() }).where(eq(views.id, existing.id));
    return existing;
  }
  const [v] = await db
    .insert(views)
    .values({
      orgId: actor.orgId,
      name,
      kind: input.kind,
      params: input.params,
      pinned: input.pinned ?? false,
      createdBy: actor.userId,
    })
    .returning();
  await audit(db, {
    ...actor,
    action: "view.save",
    entityType: "view",
    entityId: v.id,
    data: { name, kind: input.kind, params: input.params },
  });
  return v;
}

export async function updateView(
  db: DbOrTx,
  actor: Actor,
  id: string,
  patch: {
    pinned?: boolean;
    schedule?: Schedule;
    emailTo?: string | null;
    name?: string;
  },
) {
  const [v] = await db
    .select()
    .from(views)
    .where(and(eq(views.id, id), eq(views.orgId, actor.orgId)));
  if (!v) throw new Error("View not found.");
  await db
    .update(views)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(views.id, id));
  return { ...v, ...patch };
}

export async function deleteView(db: DbOrTx, actor: Actor, id: string) {
  await db.delete(views).where(and(eq(views.id, id), eq(views.orgId, actor.orgId)));
}

export async function listViews(db: DbOrTx, orgId: string, kind?: string) {
  return db
    .select()
    .from(views)
    .where(and(eq(views.orgId, orgId), kind ? eq(views.kind, kind) : undefined))
    .orderBy(asc(views.kind), asc(views.name));
}

export async function pinnedViews(db: DbOrTx, orgId: string) {
  return db
    .select()
    .from(views)
    .where(and(eq(views.orgId, orgId), eq(views.pinned, true)))
    .orderBy(asc(views.name));
}

export type Rendered = Export & {
  count: number;
  totals: (number | null)[];
  truncated: boolean;
  /** A number question: its chart and working, beside the rows. */
  summary?: Summary;
};

/** The view's rows as the list would show them, with totals of the money columns. */
export async function renderView(db: DbOrTx, orgId: string, v: { kind: string; params: Record<string, string> }, limit = 10): Promise<Rendered | null> {
  const data: (Export & { summary?: Summary }) | null = await exportRows(db, orgId, v.kind, v.params);
  if (!data) return null;
  const s = data.summary;
  const totals = data.columns.map((c, i) => {
    if (s) return i === 1 ? s.total : null;
    if (!/value|total|subtotal|open|paid|amount|freight|tax|material|labour|outside|overhead|credit limit|on hand/i.test(c)) return null;
    const nums = data.rows.map((r) => r[i]).filter((x): x is number => typeof x === "number");
    return nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100 : null;
  });
  return {
    ...data,
    rows: data.rows.slice(0, limit),
    count: data.rows.length,
    totals,
    truncated: data.rows.length > limit,
  };
}
