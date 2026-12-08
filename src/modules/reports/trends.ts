import { and, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accounts, inventoryTransactions, items, journalEntries, journalLines, projectExpenses, quotes, salesOrderLines, salesOrders, shipmentLines, shipments, timeEntries } from "@/lib/db/schema";
import { keepsStock, type Modes } from "@/lib/modes";
import { addDays, fmtMoney, fmtQty, round2 } from "@/lib/money";
import { countAccuracy } from "@/modules/counts/service";

/**
 * Four trends for Today, week by week, from what is already recorded: on-time
 * delivery, work in progress or unbilled work, inventory accuracy, quote win
 * rate. Each point is a week ending on a Sunday; the last one is this week so far.
 */
export type Trend = {
  key: string;
  label: string;
  unit: "%" | "$" | "d";
  points: { week: string; value: number | null }[];
  latest: number | null;
  hint: string;
  href: string;
  good: "up" | "down";
};

/** The Monday of the week an ISO date falls in. */
export function weekStart(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

function weeks(asOf: string, n: number): { start: string; end: string }[] {
  const first = weekStart(asOf);
  return Array.from({ length: n }, (_, i) => {
    const start = addDays(first, -7 * (n - 1 - i));
    return { start, end: addDays(start, 6) };
  });
}

const dateOf = (d: Date | string | null | undefined) => (d instanceof Date ? d.toISOString().slice(0, 10) : (d ?? ""));

export async function trends(db: DbOrTx, orgId: string, modes: Modes, asOf: string, n = 8): Promise<Trend[]> {
  const ws = weeks(asOf, n);
  const from = ws[0].start;
  const out: Trend[] = [];
  const goods = modes.make || modes.stock || modes.sellOnline;

  if (goods) {
    const rows = await db
      .select({
        shippedAt: shipments.shippedAt,
        promised: salesOrderLines.promisedDate,
        orderPromised: salesOrders.promisedDate,
      })
      .from(shipmentLines)
      .innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
      .innerJoin(salesOrderLines, eq(salesOrderLines.id, shipmentLines.orderLineId))
      .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
      .where(and(eq(shipments.orgId, orgId), eq(shipments.status, "shipped"), isNotNull(shipments.shippedAt), gte(shipments.shippedAt, new Date(`${from}T00:00:00Z`))));
    const points = ws.map((w) => {
      const inWeek = rows.filter((r) => dateOf(r.shippedAt) >= w.start && dateOf(r.shippedAt) <= w.end);
      if (!inWeek.length) return { week: w.start, value: null };
      const onTime = inWeek.filter((r) => !(r.promised ?? r.orderPromised) || dateOf(r.shippedAt) <= (r.promised ?? r.orderPromised)!).length;
      return { week: w.start, value: round2((onTime / inWeek.length) * 100) };
    });
    const latest = [...points].reverse().find((p) => p.value !== null)?.value ?? null;
    out.push({
      key: "otd",
      label: "On-time delivery",
      unit: "%",
      points,
      latest,
      hint: latest === null ? "nothing shipped in these weeks" : `${fmtQty(latest)}% of lines shipped by their promise date`,
      href: "/shipments",
      good: "up",
    });
  }

  if (modes.serve) {
    // Unbilled work: how old, on average, the hours and expenses waiting to be invoiced were at each week's end.
    const [t, e] = await Promise.all([
      db
        .select({
          workDate: timeEntries.workDate,
          amount: sql<number>`${timeEntries.hours} * ${timeEntries.billRate}`.mapWith(Number),
          billed: timeEntries.billed,
          invoiceId: timeEntries.invoiceId,
        })
        .from(timeEntries)
        .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.billable, true))),
      db
        .select({
          workDate: projectExpenses.expenseDate,
          amount: projectExpenses.amount,
          billed: projectExpenses.billed,
          invoiceId: projectExpenses.invoiceId,
        })
        .from(projectExpenses)
        .where(and(eq(projectExpenses.orgId, orgId), eq(projectExpenses.billable, true))),
    ]);
    const all = [...t, ...e].map((r) => ({
      workDate: r.workDate,
      amount: Number(r.amount),
      billed: r.billed,
    }));
    const points = ws.map((w) => {
      // Still unbilled today and done by the week's end; billed work's history is not kept, so this reads best for recent weeks.
      const open = all.filter((r) => !r.billed && r.workDate <= w.end && r.amount > 0);
      if (!open.length) return { week: w.start, value: null };
      const weighted = open.reduce((s, r) => s + r.amount * Math.max(0, (Date.parse(`${w.end}T00:00:00Z`) - Date.parse(`${r.workDate}T00:00:00Z`)) / 86_400_000), 0);
      const total = open.reduce((s, r) => s + r.amount, 0);
      return { week: w.start, value: round2(weighted / total) };
    });
    const latest = [...points].reverse().find((p) => p.value !== null)?.value ?? null;
    out.push({
      key: "unbilled",
      label: "Unbilled work, age",
      unit: "d",
      points,
      latest,
      hint: latest === null ? "nothing waiting to be invoiced" : `${fmtQty(latest)} days old on average; invoice it`,
      href: "/time",
      good: "down",
    });
  } else if (modes.make) {
    const wipAccounts = (
      await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.orgId, orgId), eq(accounts.subtype, "wip")))
    ).map((a) => a.id);
    const lines = wipAccounts.length
      ? await db
          .select({
            date: journalEntries.entryDate,
            amount: sql<number>`${journalLines.debit} - ${journalLines.credit}`.mapWith(Number),
          })
          .from(journalLines)
          .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
          .where(and(eq(journalLines.orgId, orgId), inArray(journalLines.accountId, wipAccounts), lte(journalEntries.entryDate, ws[ws.length - 1].end)))
      : [];
    const points = ws.map((w) => ({
      week: w.start,
      value: round2(lines.filter((l) => l.date <= w.end).reduce((s, l) => s + l.amount, 0)),
    }));
    const latest = points[points.length - 1]?.value ?? null;
    out.push({
      key: "wip",
      label: "Work in progress",
      unit: "$",
      points,
      latest,
      hint: latest === null ? "" : `${fmtMoney(latest)} of material and labour on the floor`,
      href: "/work-orders",
      good: "down",
    });
  }

  if (keepsStock(modes)) {
    // With cycle counts posted, accuracy is the share of counted lines that matched the book.
    const counted = await countAccuracy(db, orgId, from);
    if (counted.length) {
      const points = ws.map((w) => {
        const inWeek = counted.filter((c) => c.day >= w.start && c.day <= w.end);
        return { week: w.start, value: inWeek.length ? round2((inWeek.filter((c) => c.right).length / inWeek.length) * 100) : null };
      });
      const latest = [...points].reverse().find((p) => p.value !== null)?.value ?? null;
      const byPlace = new Map<string, { n: number; right: number }>();
      for (const c of counted) {
        const e = byPlace.get(c.location) ?? { n: 0, right: 0 };
        e.n += 1;
        if (c.right) e.right += 1;
        byPlace.set(c.location, e);
      }
      const worst = [...byPlace.entries()].map(([code, e]) => ({ code, pct: (e.right / e.n) * 100 })).sort((a, b) => a.pct - b.pct)[0];
      out.push({
        key: "accuracy",
        label: "Count accuracy",
        unit: "%",
        points,
        latest,
        hint: `${counted.filter((c) => c.right).length} of ${counted.length} counted lines right in ${n} weeks${byPlace.size > 1 && worst ? `; lowest ${worst.code} at ${Math.round(worst.pct)}%` : ""}`,
        href: "/inventory/counts",
        good: "up",
      });
    } else {
      const [adjust, value] = await Promise.all([
        db
          .select({
            postedAt: inventoryTransactions.postedAt,
            value: sql<number>`abs(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost})`.mapWith(Number),
          })
          .from(inventoryTransactions)
          .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.type, "adjust"), gte(inventoryTransactions.postedAt, new Date(`${from}T00:00:00Z`)))),
        db
          .select({
            v: sql<number>`coalesce(sum(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost}), 0)`.mapWith(Number),
          })
          .from(inventoryTransactions)
          .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
          .where(eq(inventoryTransactions.orgId, orgId)),
      ]);
      const stockValue = value[0]?.v ?? 0;
      const points = ws.map((w) => {
        if (stockValue <= 0) return { week: w.start, value: null };
        const adj = adjust.filter((a) => dateOf(a.postedAt) >= w.start && dateOf(a.postedAt) <= w.end).reduce((s, a) => s + a.value, 0);
        return {
          week: w.start,
          value: round2(Math.max(0, 100 - (adj / stockValue) * 100)),
        };
      });
      const latest = points[points.length - 1]?.value ?? null;
      const adjWeek = adjust.filter((a) => dateOf(a.postedAt) >= ws[ws.length - 1].start).reduce((s, a) => s + a.value, 0);
      out.push({
        key: "accuracy",
        label: "Inventory accuracy",
        unit: "%",
        points,
        latest,
        hint: latest === null ? "no stock on the shelf" : adjWeek ? `${fmtMoney(adjWeek)} adjusted this week against ${fmtMoney(stockValue)} on the shelf` : "no count adjustments this week",
        href: "/inventory",
        good: "up",
      });
    }
  }

  const decided = await db
    .select({
      status: quotes.status,
      at: quotes.updatedAt,
      subtotal: quotes.subtotal,
    })
    .from(quotes)
    .where(and(eq(quotes.orgId, orgId), inArray(quotes.status, ["accepted", "lost"]), gte(quotes.updatedAt, new Date(`${from}T00:00:00Z`))));
  const points = ws.map((w) => {
    const inWeek = decided.filter((q) => dateOf(q.at) >= w.start && dateOf(q.at) <= w.end);
    if (!inWeek.length) return { week: w.start, value: null };
    return {
      week: w.start,
      value: round2((inWeek.filter((q) => q.status === "accepted").length / inWeek.length) * 100),
    };
  });
  const latest = [...points].reverse().find((p) => p.value !== null)?.value ?? null;
  const won = decided.filter((q) => q.status === "accepted").length;
  out.push({
    key: "winrate",
    label: "Quote win rate",
    unit: "%",
    points,
    latest,
    hint: decided.length ? `${won} of ${decided.length} quotes decided in ${n} weeks were won` : `no quotes decided in ${n} weeks`,
    href: "/quotes",
    good: "up",
  });
  return out;
}
