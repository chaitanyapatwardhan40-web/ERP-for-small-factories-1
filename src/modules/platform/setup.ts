import { and, eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { auditLog, customers, dailySales, items, memberships, orgs, projects, quotes, salesOrders } from "@/lib/db/schema";
import { labelsFor, modesOf, type Modes } from "@/lib/modes";

export type SetupItem = { key: string; label: string; href: string; done: boolean; hint?: string };
export type Setup = { items: SetupItem[]; done: number; total: number; complete: boolean; dismissed: boolean };

const count = async (db: DbOrTx, table: PgTable, orgId: string) => {
  const col = (table as unknown as Record<string, unknown>).orgId as Parameters<typeof eq>[0];
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(eq(col, orgId));
  return Number(r?.n ?? 0);
};

/**
 * The first hour: what a new company does to be running, read off the data
 * itself so it ticks as the work is done. Shown on Today until everything is
 * done or the owner closes it.
 */
export async function setupChecklist(db: DbOrTx, orgId: string): Promise<Setup> {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const modes: Modes = modesOf(org?.settings);
  const labels = labelsFor(modes);
  const company = org?.settings.company;
  const [nCustomers, nItems, nQuotes, nOrders, nProjects, nSales, nPeople, imports] = await Promise.all([
    count(db, customers, orgId),
    count(db, items, orgId),
    count(db, quotes, orgId),
    count(db, salesOrders, orgId),
    modes.serve ? count(db, projects, orgId) : Promise.resolve(0),
    modes.retail ? count(db, dailySales, orgId) : Promise.resolve(0),
    count(db, memberships, orgId),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, "import.run"))),
  ]);
  const item = labels.item.toLowerCase();
  const items_: SetupItem[] = [
    { key: "company", label: "Add your company's address and phone", href: "/settings", done: !!(company?.address?.line1 || company?.phone || company?.email), hint: "They print on quotes, invoices and purchase orders." },
    { key: "customer", label: "Add your first customer", href: "/customers/new", done: nCustomers > 0 },
    { key: "item", label: `Add your first ${item}`, href: "/items/new", done: nItems > 0 },
    { key: "import", label: "Load what you already have", href: "/import", done: (imports[0]?.n ?? 0) > 0 || nItems >= 10 || nCustomers >= 10, hint: "Customers, vendors and items from QuickBooks, Xero, Sage 100 or a spreadsheet." },
    { key: "quote", label: "Write your first quote", href: "/quotes/new", done: nQuotes > 0 },
    modes.retail && !modes.make && !modes.stock
      ? { key: "sales", label: "Enter your first day's sales", href: "/sales/new", done: nSales > 0 }
      : modes.serve && !modes.make && !modes.stock
        ? { key: "project", label: "Start your first project", href: "/projects/new", done: nProjects > 0 }
        : { key: "order", label: "Create your first sales order", href: "/orders/new", done: nOrders > 0 },
    { key: "invite", label: "Invite a colleague", href: "/settings#people", done: nPeople > 1, hint: "Everyone is included in the price." },
  ];
  const done = items_.filter((i) => i.done).length;
  return { items: items_, done, total: items_.length, complete: done === items_.length, dismissed: !!org?.settings.setup?.dismissed };
}
