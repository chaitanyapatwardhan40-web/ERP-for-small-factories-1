import { aiConfigured, aiText } from "@/lib/ai";
import { flagsFor } from "@/modules/flags/service";
import { summarize, type Summary } from "@/modules/reports/summary";
import { parseSummary } from "@/modules/reports/summary-spec";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  assets,
  customers,
  downtimeLogs,
  employees,
  gauges,
  invoices,
  items,
  laborEntries,
  locations,
  maintenanceTasks,
  ncrs,
  purchaseOrders,
  quoteLines,
  quotes,
  salesOrders,
  shipments,
  vendorBills,
  vendors,
  workOrderOperations,
  workOrders,
  activities,
  orgs,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import type { Ctx } from "@/lib/tenancy";
import { NUMBER_RE, parseHours, parseMoney } from "./parse";
import { orgModes, orgProfile } from "@/modules/platform/service";
import { hiddenByModes } from "@/lib/nav";
import { keepsStock, type Modes } from "@/lib/modes";
import { deleteProject, invoiceProject, listProjects, logTime, runningTimers, startTimer, stopTimer, timesheet, unbilled } from "@/modules/projects/service";
import { helpFor, searchHelp } from "@/content/help";
import { backorders } from "@/modules/sales/backorders";
import { assertCan } from "@/lib/tenancy";
import { addDays, fmtDate, fmtDay, fmtMoney, fmtQty, today } from "@/lib/money";
import { qtyWords } from "@/lib/units";
import { listLots, lotStory } from "@/modules/trace/service";
import { listSerials } from "@/modules/contract/serials";
import { clearToBuild, waitingOnCustomers } from "@/modules/contract/kits";
import { shortageReport, latePoLines, createPurchaseOrder, deletePurchaseOrder, linesWithoutLot, receivePurchaseOrder, payBill, setPoStatus, PO_OPEN_STATUSES } from "@/modules/purchasing/service";
import { todaySummary } from "@/modules/reports/service";
import { onHand, stockByLocation } from "@/modules/inventory/service";
import { arAging, apAging, createInvoiceFromShipment, recordCustomerPayment, shipOrderInFull } from "@/modules/shipping/service";
import { addOrderLine, confirmOrder, deleteOrder, deleteQuote, setQuoteStatus } from "@/modules/sales/service";
import { winQuote } from "@/modules/sales/win";
import { hoursVariance, partHistories } from "@/modules/sales/history";
import { clockIn, createWorkOrder, deleteWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { dayWords, jobWords, loadSchedule, orderShipDates, shipDateWords, shipDates } from "@/modules/schedule/service";
import { balanceOfSubtype } from "@/modules/books/service";
import { accuracyByLocation, createCountSession, dueForCounting, type NewCount } from "@/modules/counts/service";
import { wipByJob } from "@/modules/reports/wip";
import { orderMargin, projectMargin, workOrderMargin } from "@/modules/reports/margin";
import { documentSummary, sendDocument, type DocKind } from "@/modules/messages/service";
import { buyLabel, labelMode, labelSetup, quoteLabel } from "@/modules/labels/service";
import { TRACKING_WORDS } from "@/modules/labels/easypost";
import { ordersFromOutside, SOURCE_WORDS } from "@/modules/webshop/service";

/**
 * The assistant understands a fixed set of commands with plain-language
 * patterns, so it works with no external service. When an API key is set,
 * free text that matches nothing is sent to a language model that picks one
 * of the same commands; the model never acts on its own.
 */

export type Suggestion = { label: string; href?: string; text?: string };
export type AssistantResult =
  | { type: "navigate"; href: string; label: string }
  | { type: "answer"; title: string; lines?: string[]; rows?: { label: string; detail?: string; href?: string }[]; href?: string }
  | { type: "confirm"; title: string; summary: string[]; action: { command: string; args: Record<string, unknown> } }
  | { type: "done"; message: string; href?: string }
  | { type: "help"; message: string; suggestions: Suggestion[] }
  /** A number question: chart, rows and the working, with a way to keep it as a view. */
  | { type: "figure"; summary: Summary; name: string };

export type PageContext = { pathname: string };

const SCREENS: [RegExp, string, string][] = [
  [/^(purchase orders?|pos?|purchasing)$/, "/purchasing", "Purchase orders"],
  [/^(receiving|receipts|receiving log)$/, "/purchasing/receipts", "Receiving log"],
  [/^(shortages?|what to buy|buy list)$/, "/purchasing/shortages", "What to buy"],
  [/^(sales orders?|orders?)$/, "/orders", "Sales orders"],
  [/^(back ?orders?|on back ?order)$/, "/orders/backorders", "Backorders"],
  [/^quotes?$/, "/quotes", "Quotes"],
  [/^customers?$/, "/customers", "Customers"],
  [/^vendors?|suppliers?$/, "/vendors", "Vendors"],
  [/^(items?|parts?|boms?|items? and boms?)$/, "/items", "Items"],
  [/^(inventory|stock)$/, "/inventory", "Inventory"],
  [/^(cycle counts?|count sheets?|counts)$/, "/inventory/counts", "Cycle counts"],
  [/^(lots?|heats?|certs?|lots? and certs?|mill certs?|traceability)$/, "/lots", "Lots and certs"],
  [/^(serial numbers?|serials)$/, "/lots?from=serials", "Serial numbers"],
  [/^(wip ledger|work in process|unbilled work)$/, "/books/wip", "WIP and unbilled"],
  [/^(front line|phones|devices)$/, "/go", "Front line"],
  [/^(work orders?|wos?|jobs?)$/, "/work-orders", "Work orders"],
  [/^schedule$/, "/schedule", "Schedule"],
  [/^(shop floor|floor)$/, "/shop-floor", "Shop floor"],
  [/^shipments?$/, "/shipments", "Shipments"],
  [/^invoices?$/, "/invoices", "Invoices"],
  [/^(receive payment|payments?)$/, "/invoices/receive", "Receive payment"],
  [/^(bills?|vendor bills|payables)$/, "/bills", "Vendor bills"],
  [/^(ledger|books|journal|gl)$/, "/books", "Ledger"],
  [/^reports?$/, "/books/reports", "Reports"],
  [/^bank$/, "/books/bank", "Bank reconciliation"],
  [/^(recurring|templates)$/, "/books/recurring", "Recurring entries"],
  [/^budgets?$/, "/books/budgets", "Budgets"],
  [/^(chart|accounts|chart of accounts|periods)$/, "/books/accounts", "Chart of accounts"],
  [/^(quality|inspections?)$/, "/quality", "Inspections"],
  [/^(ncrs?|capas?)$/, "/quality/ncrs", "NCRs and CAPAs"],
  [/^gauges?$/, "/quality/gauges", "Gauges"],
  [/^(people|employees?)$/, "/people", "Employees"],
  [/^(maintenance|machines?)$/, "/maintenance", "Maintenance"],
  [/^documents?$/, "/documents", "Documents"],
  [/^import$/, "/import", "Import"],
  [/^settings$/, "/settings", "Settings"],
  [/^(connections|easypost|shopify|labels? service|order page|customer portal|portal)$/, "/settings/connections", "Connections"],
  [/^(api|api keys?|webhooks?|developers?|integrations?)$/, "/settings/api", "API and webhooks"],
  [/^(accountant|for (the|my|our) accountant|accountant'?s? export|journal export|quickbooks export|xero export)$/, "/books/accountant", "For your accountant"],
  [/^(projects?|jobs?)$/, "/projects", "Projects"],
  [/^(time|timesheets?|time (and|&) expenses|hours)$/, "/time", "Time & expenses"],
  [/^(today|home|dashboard)$/, "/", "Today"],
  [/^(help|support|how-?to|docs)$/, "/help", "Help"],
  [/^(walkthrough|tour|guide|how do i start|getting started)$/, "/walkthrough", "Walkthrough"],
];


function pad(n: string) {
  return n.padStart(5, "0");
}

async function findByNumber(db: DbOrTx, orgId: string, prefix: string, num: string): Promise<{ href: string; label: string; id: string; kind: string } | null> {
  const number = `${prefix.toUpperCase()}-${pad(num)}`;
  const q = async <T extends { id: string }>(table: { id: unknown; number: unknown; orgId: unknown }, href: string, kind: string) => {
    const rows = (await db.select().from(table as never).where(and(eq(table.orgId as never, orgId), eq(table.number as never, number))).limit(1)) as T[];
    return rows[0] ? { href: `${href}/${rows[0].id}`, label: number, id: rows[0].id, kind } : null;
  };
  switch (prefix.toUpperCase()) {
    case "SO":
      return q(salesOrders, "/orders", "order");
    case "PO":
      return q(purchaseOrders, "/purchasing", "po");
    case "WO":
      return q(workOrders, "/work-orders", "wo");
    case "INV":
    case "CM":
      return q(invoices, "/invoices", "invoice");
    case "Q":
      return q(quotes, "/quotes", "quote");
    case "SH":
      return q(shipments, "/shipments", "shipment");
    case "BILL":
      return q(vendorBills, "/bills", "bill");
    case "PRJ":
      return q(projects, "/projects", "project");
    case "NCR":
    case "CAPA":
      return (await q(ncrs, "/quality/ncrs", "ncr")) ? { href: "/quality/ncrs", label: number, id: "", kind: "ncr" } : null;
    default:
      return null;
  }
}

/** The record behind the current page, so "this" and "it" resolve. */
async function pageRecord(db: DbOrTx, orgId: string, pathname: string) {
  const m = pathname.match(/^\/(orders|purchasing|work-orders|invoices|quotes|shipments|bills|customers|vendors|items|projects)\/([0-9a-f-]{36})/);
  if (!m) return null;
  const [, section, id] = m;
  const map: Record<string, { table: { id: unknown; orgId: unknown; number?: unknown; name?: unknown; sku?: unknown }; kind: string }> = {
    orders: { table: salesOrders, kind: "order" },
    purchasing: { table: purchaseOrders, kind: "po" },
    "work-orders": { table: workOrders, kind: "wo" },
    invoices: { table: invoices, kind: "invoice" },
    quotes: { table: quotes, kind: "quote" },
    shipments: { table: shipments, kind: "shipment" },
    bills: { table: vendorBills, kind: "bill" },
    customers: { table: customers, kind: "customer" },
    vendors: { table: vendors, kind: "vendor" },
    items: { table: items, kind: "item" },
    projects: { table: projects, kind: "project" },
  };
  const t = map[section];
  const rows = (await db.select().from(t.table as never).where(and(eq(t.table.id as never, id), eq(t.table.orgId as never, orgId))).limit(1)) as Record<string, string>[];
  if (!rows[0]) return null;
  return { kind: t.kind, id, label: rows[0].number ?? rows[0].sku ?? rows[0].name ?? id, row: rows[0] };
}

const money = (n: number) => fmtMoney(n);

export async function interpret(db: DbOrTx, ctx: Ctx, rawText: string, page: PageContext, opts: { model?: boolean } = {}): Promise<AssistantResult> {
  const text = rawText.trim().replace(/\s+/g, " ");
  const lower = text.toLowerCase();
  const orgId = ctx.orgId;
  if (!text) return help("Try one of these.", await orgModes(db, orgId));

  // --- "this" / "it": the record on the current page.
  const here = await pageRecord(db, orgId, page.pathname);
  // Screens the company has switched off are not offered; "jobs" means projects to a contractor and work orders to a shop.
  const { modes, businessType } = await orgProfile(db, orgId);
  const screens = SCREENS.filter(([, href]) => !hiddenByModes(href, modes));

  // --- Navigation to a screen.
  const nav = lower.match(/^(?:go to|open|show|show me|take me to|goto)\s+(?:the\s+)?(.+)$/) ?? (screens.some(([re]) => re.test(lower)) ? [null, lower] : null);
  if (nav) {
    const target = nav[1].replace(/\s+(page|screen|list)$/, "");
    const screen = screens.find(([re]) => re.test(target));
    if (screen) return { type: "navigate", href: screen[1], label: screen[2] };
  }

  // --- "How do I…": answer from the help entries.
  const howto = lower.match(/^(?:how do (?:i|we|you)|how to|how can (?:i|we)|where do (?:i|we)|help(?: me)?(?: with)?)\s+(.+?)\??$/);
  if (howto) {
    const hits = searchHelp(howto[1], 3, helpFor(modes, businessType));
    if (hits.length) {
      const best = hits[0];
      return {
        type: "answer",
        title: best.title,
        lines: best.steps,
        rows: hits.slice(1).map((h) => ({ label: h.title, href: `/help?q=${encodeURIComponent(h.title)}` })),
        href: best.href ?? `/help?q=${encodeURIComponent(howto[1])}`,
      };
    }
    return { type: "navigate", href: `/help?q=${encodeURIComponent(howto[1])}`, label: "Search help" };
  }

  // --- Document numbers anywhere in the text: "open SO-00057", "SO 57".
  const numMatch = text.match(NUMBER_RE);
  const doc = numMatch ? await findByNumber(db, orgId, numMatch[1], numMatch[2]) : null;
  // "this" points at the record on screen; so does a request that only makes sense on one ("buy a label" on a shipment).
  const onScreen = /(this|it|here|current)\b/.test(lower) || /^(buy (a )?label|print (a )?label|label|track|tracking)$/.test(lower);
  const target = doc ?? (onScreen && here ? { href: page.pathname, label: here.label, id: here.id, kind: here.kind } : null);
  if (!target && /^(buy (a )?label|print (a )?label)$/.test(lower)) return help("Open the shipment, then ask: buy a label.");

  // --- Actions on a document.
  if (target) {
    // "when will WO-00041 be done", "when does SO-00041 ship", and "when will this be done" on a job or an order.
    if (modes.make && (target.kind === "wo" || target.kind === "order") && /^when (?:will|does|is|can)\b.*\b(?:done|finish(?:ed)?|ship(?:ped)?|ready|complete(?:d)?|go out)\??$/.test(lower)) {
      if (target.kind === "wo") {
        const j = (await loadSchedule(db, orgId)).byJob.get(target.id);
        if (!j) return { type: "answer", title: `${target.label} is not on the schedule`, lines: ["It is complete, closed or cancelled."], href: target.href };
        return {
          type: "answer",
          title: `${target.label} is done ${fmtDay(j.finishOn)} and can ship ${fmtDay(j.shipOn)}`,
          lines: [j.daysLate > 0 ? `${j.daysLate} ${j.daysLate === 1 ? "day" : "days"} after it is due (${fmtDay(j.due)}).` : j.due ? `In time for ${fmtDay(j.due)}.` : "It has no due date.", `What is left: ${jobWords(j)}.`],
          href: target.href,
        };
      }
      const o = await orderShipDates(db, orgId, target.id);
      if (!o.shipOn) return { type: "answer", title: `${target.label} has nothing left to ship`, href: target.href };
      return {
        type: "answer",
        title: `${target.label} can ship ${fmtDay(o.shipOn)}`,
        rows: o.lines.map((l) => ({ label: l.sku, detail: l.job ? `${l.job.number} done ${fmtDay(l.job.finishOn)}${l.promised && l.shipOn && l.shipOn > l.promised ? `, after the ${fmtDay(l.promised)} promised` : ""}` : l.asked ? `no job yet · ${shipDateWords(l.asked)}` : "nothing to make" })),
        href: target.href,
      };
    }
    if (/^(receive|receive all|receive in full|receive this|receive it)\b/.test(lower) && target.kind === "po") {
      return receiveConfirm(db, ctx, target.id);
    }
    if (/^(ship|ship in full|ship this|ship it|ship everything)\b/.test(lower) && target.kind === "order") {
      return shipConfirm(db, ctx, target.id, /\b(no invoice|without invoic)/.test(lower) ? false : true);
    }
    if (/^(buy (a )?label|label|print (a )?label)\b/.test(lower) && target.kind === "shipment") {
      const mode = await labelMode(db, orgId);
      if (mode === "off") return { type: "navigate", href: "/settings/connections", label: "Connect EasyPost first, in Connections" };
      const setup = await labelSetup(db, orgId, target.id);
      if (setup.live) return { type: "answer", title: `${target.label} already has a label`, lines: [`${setup.live.carrier} ${setup.live.service}, tracking ${setup.live.trackingCode}`], href: `/shipments/${target.id}` };
      const q = await quoteLabel(db, ctx, target.id, setup.parcel);
      const best = q.rates[0];
      if (!best) return help(q.note ?? "No carrier offered a price for this parcel.");
      return {
        type: "confirm",
        title: `Buy a ${best.carrier} ${best.service} label for ${target.label}: ${money(best.amount)}`,
        summary: [`${setup.parcel.weightLb} lb in a ${setup.parcel.length} × ${setup.parcel.width} × ${setup.parcel.height} in box; change it on the shipment for another size`, mode === "sample" ? "Sample company: the label is made up and marked SAMPLE" : "The cheapest offered; the cost posts to Shipping and Postage", setup.notifyTo ? `Tracking goes to ${setup.notifyTo} when it ships` : "No email on file for the tracking"],
        action: { command: "buy_label", args: { shipmentId: target.id, providerShipmentId: q.providerShipmentId, rateId: best.id, ...setup.parcel } },
      };
    }
    if (/^(track|tracking|where is)\b/.test(lower) && target.kind === "shipment") {
      const setup = await labelSetup(db, orgId, target.id);
      const l = setup.live;
      if (!l) return { type: "answer", title: `${target.label}: ${setup.shipment.carrier ?? "no carrier"}${setup.shipment.tracking ? ` ${setup.shipment.tracking}` : ""}`, lines: ["No label bought here, so no tracking updates."], href: `/shipments/${target.id}` };
      return {
        type: "answer",
        title: `${target.label}: ${TRACKING_WORDS[l.trackingStatus ?? "unknown"] ?? l.trackingStatus}`,
        lines: [`${l.carrier} ${l.service}, tracking ${l.trackingCode}`, l.estDelivery && l.trackingStatus !== "delivered" ? `Expected ${fmtDate(l.estDelivery)}` : ""].filter(Boolean),
        href: l.trackingUrl ?? `/shipments/${target.id}`,
      };
    }
    if (/^(invoice|bill the customer)\b/.test(lower) && target.kind === "shipment") {
      const [sh] = await db.select().from(shipments).where(eq(shipments.id, target.id));
      if (!sh) return help("Shipment not found.");
      if (sh.invoiceId) return { type: "navigate", href: `/invoices/${sh.invoiceId}`, label: "Already invoiced; opening the invoice" };
      return { type: "confirm", title: `Invoice ${target.label}`, summary: ["Creates the invoice at order prices with the default tax rate", "Posts receivables and revenue"], action: { command: "invoice_shipment", args: { shipmentId: target.id } } };
    }
    if (/^(confirm)\b/.test(lower) && target.kind === "order") {
      return { type: "confirm", title: `Confirm ${target.label}`, summary: ["Moves the order from draft to confirmed", "Credit checks apply"], action: { command: "confirm_order", args: { orderId: target.id } } };
    }
    if (/^(release)\b/.test(lower) && target.kind === "wo") {
      return { type: "confirm", title: `Release ${target.label}`, summary: ["Puts the work order on the floor and the schedule"], action: { command: "release_wo", args: { workOrderId: target.id } } };
    }
    if (target.kind === "project") {
      const hrs = parseHours(lower);
      if (/^(log|add|record|book)\b/.test(lower) && hrs) {
        const who = text.match(/\bfor\s+([A-Za-z][A-Za-z .'-]+?)(?:\s*:|$)/)?.[1];
        const emp = who ? await findEmployee(db, orgId, who) : await myEmployee(db, ctx);
        if (!emp) return help(who ? `No one like "${who}".` : "Add yourself under People first, or say who: log 2 hours on PRJ-00003 for Dana.");
        const notes = text.includes(":") ? text.slice(text.indexOf(":") + 1).trim() : "";
        return { type: "confirm", title: `Log ${fmtQty(hrs)} h on ${target.label}`, summary: [`${emp.name}, today`, notes || "Billable at the project's rate"], action: { command: "log_time", args: { projectId: target.id, employeeId: emp.id, hours: hrs, notes } } };
      }
      if (/^(start|begin)\b.*\b(timer|clock|work)/.test(lower) || /^clock in\b/.test(lower)) {
        const emp = await myEmployee(db, ctx);
        if (!emp) return help("Add yourself under People first.");
        return { type: "confirm", title: `Start a timer on ${target.label}`, summary: [`For ${emp.name}`, "Any timer already running for them stops first"], action: { command: "start_timer", args: { projectId: target.id, employeeId: emp.id } } };
      }
      if (/^(invoice|bill)\b/.test(lower)) {
        const u = await unbilled(db, orgId, target.id);
        const [p] = await db.select().from(projects).where(eq(projects.id, target.id));
        if (p?.billing === "fixed") {
          const amt = parseMoney(lower);
          if (!amt) return help(`${target.label} is fixed price. Say the amount: invoice 2500 on ${target.label}.`);
          return { type: "confirm", title: `Invoice ${money(amt)} on ${target.label}`, summary: ["Progress billing on the fixed price", "Posts receivables and revenue, dated today"], action: { command: "invoice_project", args: { projectId: target.id, amount: amt } } };
        }
        if (!u.total) return { type: "answer", title: `Nothing unbilled on ${target.label}`, lines: ["Logged hours and expenses show here until they are invoiced."], href: `/projects/${target.id}` };
        return { type: "confirm", title: `Invoice ${money(u.total)} on ${target.label}`, summary: [`${fmtQty(u.hours)} h (${money(u.timeAmount)}) and ${u.expenses.length} expense${u.expenses.length === 1 ? "" : "s"} (${money(u.expenseAmount)})`, "Posts receivables and revenue, dated today"], action: { command: "invoice_project", args: { projectId: target.id } } };
      }
      if (/^(delete|remove|trash)\b/.test(lower)) {
        return { type: "confirm", title: `Delete ${target.label}`, summary: ["Removes the project for good", "Only projects with no time, expenses or invoices can go"], action: { command: "delete_doc", args: { kind: "project", id: target.id } } };
      }
    }
    // --- Did we make money on it?
    if (/\b(margin|make money|did we make|what did we make|profit|profitable|cost us)\b/.test(lower) && ["order", "wo", "project"].includes(target.kind)) {
      const m = target.kind === "order" ? await orderMargin(db, orgId, target.id) : target.kind === "wo" ? await workOrderMargin(db, orgId, target.id) : await projectMargin(db, orgId, target.id);
      const pct = m.marginPct === null ? "" : ` (${m.marginPct.toFixed(1)}%)`;
      return {
        type: "answer",
        title: `${target.label}: ${money(m.margin)} margin${pct}`,
        lines: [`Price ${money(m.price)}, ${m.actual ? "cost" : "estimated cost"} ${money(m.cost)}${m.actual ? `, estimated ${money(m.estimate.total)}` : ""}`, m.explain],
        href: target.href,
      };
    }
    // --- Email the document to its customer or vendor.
    if (/^(email|e-mail|mail|send)\b/.test(lower) && ["quote", "order", "po", "invoice"].includes(target.kind)) {
      const kind = target.kind as DocKind;
      const doc = await documentSummary(db, orgId, kind, target.id);
      if (!doc) return help("Document not found.");
      const typed = text.match(/\bto\s+([^\s@]+@[^\s@]+\.[^\s@]+)/i)?.[1];
      const to = typed ?? doc.partyEmail;
      if (!to) return help(`${doc.partyName} has no email on file. Say where: email ${target.label} to someone@example.com.`);
      return {
        type: "confirm",
        title: `Email ${doc.title.toLowerCase()} ${doc.number} to ${to}`,
        summary: [`${doc.lines.length} line${doc.lines.length === 1 ? "" : "s"}, ${money(doc.total)}, with a link to view or print`, kind === "quote" ? "A draft quote becomes sent" : kind === "po" ? "A draft purchase order becomes sent" : "Delivery and opens show on the document"],
        action: { command: "send_document", args: { kind, id: target.id, to } },
      };
    }
    if (/^(delete|remove|trash)\b/.test(lower) && ["po", "order", "quote", "wo"].includes(target.kind)) {
      const what = { po: "purchase order", order: "sales order", quote: "quote", wo: "work order" }[target.kind as "po" | "order" | "quote" | "wo"];
      return {
        type: "confirm",
        title: `Delete ${target.label}`,
        summary: [`Removes the ${what} for good; the audit log keeps the number`, "Only documents with nothing received, shipped, billed or started can go"],
        action: { command: "delete_doc", args: { kind: target.kind, id: target.id } },
      };
    }
    if (/^(close|close short)\b/.test(lower) && target.kind === "po") {
      return { type: "confirm", title: `Close ${target.label} short`, summary: ["Cancels whatever has not been received", "The PO stops counting as on order"], action: { command: "close_po", args: { poId: target.id, reason: text.replace(NUMBER_RE, "").replace(/^(close short|close)\s*/i, "").trim() || "Closed from assistant" } } };
    }
    if (/^(pay)\b/.test(lower) && target.kind === "bill") {
      const [b] = await db.select().from(vendorBills).where(eq(vendorBills.id, target.id));
      if (!b) return help("Bill not found.");
      const open = Number(b.total) - Number(b.amountPaid);
      const amt = parseMoney(lower) ?? open;
      return { type: "confirm", title: `Pay ${target.label}`, summary: [`${money(amt)} of ${money(open)} open`, "Posts cash and payables, dated today"], action: { command: "pay_bill", args: { billId: target.id, amount: amt } } };
    }
    if (/^(record|log|take)?\s*(a\s+)?payment\b|^pay(ment)?\b|^paid\b/.test(lower) && target.kind === "invoice") {
      const [inv] = await db.select().from(invoices).where(eq(invoices.id, target.id));
      if (!inv) return help("Invoice not found.");
      const open = Number(inv.total) - Number(inv.amountPaid);
      const amt = parseMoney(lower) ?? open;
      return { type: "confirm", title: `Payment on ${target.label}`, summary: [`${money(amt)} of ${money(open)} open`, "Posts cash and receivables, dated today"], action: { command: "customer_payment", args: { invoiceId: target.id, amount: amt } } };
    }
    if (/^(mark|set)\b.*\b(sent)\b/.test(lower) && target.kind === "quote") return { type: "confirm", title: `Mark ${target.label} sent`, summary: ["Quote status becomes sent"], action: { command: "quote_status", args: { quoteId: target.id, status: "sent" } } };
    if (/\b(won|accept(ed)?)\b/.test(lower) && target.kind === "quote") {
      const ql = await db.select({ itemId: quoteLines.itemId, partNo: quoteLines.partNo, breaks: quoteLines.breaks }).from(quoteLines).where(eq(quoteLines.quoteId, target.id));
      const parts = ql.filter((l) => !l.itemId && l.partNo).length;
      return {
        type: "confirm",
        title: `Won ${target.label}`,
        summary: [
          "Creates the sales order from the quote lines",
          ...(parts ? [`${parts === 1 ? "The new part becomes an item" : `${parts} new parts become items`} with the routing and material from the estimate`] : []),
          ...(ql.some((l) => l.breaks.length) ? ["Each line at its first quantity; open the quote to pick another"] : []),
          "Confirms the order after the credit check, and makes the work orders for made parts",
        ],
        action: { command: "accept_quote", args: { quoteId: target.id } },
      };
    }
    if (/\b(lost)\b/.test(lower) && target.kind === "quote") return { type: "confirm", title: `Mark ${target.label} lost`, summary: ["Quote status becomes lost"], action: { command: "quote_status", args: { quoteId: target.id, status: "lost", reason: text.replace(NUMBER_RE, "").replace(/.*lost:?\s*/i, "").trim() } } };
    if (/^(add)\b/.test(lower) && target.kind === "order") {
      const m = lower.match(/add\s+(\d+(?:\.\d+)?)?\s*(?:x\s*)?([a-z0-9][a-z0-9\-_.]+)\s*(?:qty\s*(\d+(?:\.\d+)?))?/);
      const sku = m?.[2];
      const qty = Number(m?.[1] ?? m?.[3] ?? 1);
      const it = sku ? await findItem(db, orgId, sku) : null;
      if (!it) return help(`Which item? Try "add 5 SA-BRACKET-L to ${target.label}".`);
      return { type: "confirm", title: `Add ${fmtQty(qty)} × ${it.sku} to ${target.label}`, summary: ["Price from the customer's price list", "Logged in the order's change log"], action: { command: "add_order_line", args: { orderId: target.id, itemId: it.id, qty } } };
    }
    if (/^(mark|set)\b.*\bsent\b/.test(lower) && target.kind === "po") return { type: "confirm", title: `Mark ${target.label} sent`, summary: ["PO status becomes sent"], action: { command: "po_status", args: { poId: target.id, status: "sent" } } };
    // Plain number: just open it.
    if (doc && !/^(create|make|new|clock)/.test(lower)) return { type: "navigate", href: doc.href, label: `Open ${doc.label}` };
  }

  // --- Clock in: "clock in Pat on WO-00050" / "clock Pat in on WO-00050 op 20".
  const clock = lower.match(/^clock\s+(?:in\s+)?([a-z][a-z .'-]+?)\s+(?:in\s+)?on\s+(wo-?\d+)(?:\s+op\s*(\d+))?/);
  if (clock) {
    const emp = await findEmployee(db, orgId, clock[1]);
    const wo = await findByNumber(db, orgId, "WO", clock[2].replace(/\D/g, ""));
    if (!emp) return help(`No employee called "${clock[1]}".`);
    if (!wo) return help(`No work order ${clock[2].toUpperCase()}.`);
    const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq));
    const op = clock[3] ? ops.find((o) => o.seq === Number(clock[3])) : ops.find((o) => o.status !== "complete");
    if (!op) return help("No open operation on that work order.");
    return { type: "confirm", title: `Clock ${emp.name} in on ${wo.label} op ${op.seq}`, summary: [op.name, "Starts a labour entry now"], action: { command: "clock_in", args: { operationId: op.id, employeeId: emp.id } } };
  }

  // --- Create work order: "make 10 KIT-ROBOT-ARM" / "work order for KIT-X qty 5 due 2026-12-01".
  const mk = lower.match(/^(?:make|build|create (?:a )?work order for|work order for|wo for)\s+(\d+(?:\.\d+)?)?\s*(?:x\s*)?([a-z0-9][a-z0-9\-_.]+)(?:\s+(?:qty|x)\s*(\d+(?:\.\d+)?))?(?:.*?due\s+(\d{4}-\d{2}-\d{2}))?/);
  if (mk) {
    const it = await findItem(db, orgId, mk[2]);
    if (!it) return help(`No item "${mk[2].toUpperCase()}".`);
    const qty = Number(mk[1] ?? mk[3] ?? 1);
    return { type: "confirm", title: `Work order for ${fmtQty(qty)} × ${it.sku}`, summary: [it.name, mk[4] ? `Due ${fmtDate(mk[4])}` : "Due date from the item lead time", "Explodes the BOM and copies the routing"], action: { command: "create_wo", args: { itemId: it.id, qty, dueDate: mk[4] ?? null } } };
  }

  // --- POs from shortages: "create pos for shortages" / "order shortages from allied".
  if (/^(create|raise|make|order)\b.*\b(shortages?|what to buy|buy list)\b/.test(lower) || /^order (all )?shortages/.test(lower)) {
    const vendorName = lower.match(/\bfrom\s+(.+)$/)?.[1];
    const report = await shortageReport(db, orgId);
    let rows = report.filter((r) => r.preferredVendorId);
    let vendor: { id: string; name: string } | null = null;
    if (vendorName) {
      vendor = await findVendor(db, orgId, vendorName);
      if (!vendor) return help(`No vendor like "${vendorName}".`);
      rows = rows.filter((r) => r.preferredVendorId === vendor!.id);
    }
    if (!rows.length) return { type: "answer", title: "Nothing to order", lines: [report.length ? `${report.length} short items have no preferred vendor; set one on the item or the vendor's price list.` : "Stock and open POs cover every reorder point."], href: "/purchasing/shortages" };
    const byVendor = new Map<string, typeof rows>();
    for (const r of rows) byVendor.set(r.preferredVendorId!, [...(byVendor.get(r.preferredVendorId!) ?? []), r]);
    const vnames = await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, [...byVendor.keys()]));
    const summary = [...byVendor.entries()].map(([vid, rs]) => `${vnames.find((v) => v.id === vid)?.name}: ${rs.map((r) => `${r.buyFactor !== 1 ? qtyWords(r.buyQty, r.buyUom) : fmtQty(r.buyQty)} × ${r.sku}`).join(", ")} (${money(rs.reduce((s, r) => s + r.buyQty * r.lastCost, 0))})`);
    return { type: "confirm", title: `Create ${byVendor.size} purchase order${byVendor.size > 1 ? "s" : ""}`, summary, action: { command: "pos_from_shortages", args: { itemIds: rows.map((r) => r.itemId) } } };
  }

  // --- Note on a party: "note on helix: called about delivery" / "follow up with helix tomorrow: ...".
  const note = text.match(/^(?:note on|log (?:a )?note on|note for|follow[- ]?up (?:with|on))\s+(.+?)(?:\s+(today|tomorrow|next week|on \d{4}-\d{2}-\d{2}))?\s*:\s*(.+)$/i);
  if (note) {
    const party = await findParty(db, orgId, note[1]);
    if (!party) return help(`No customer, vendor or lead like "${note[1]}".`);
    const when = note[2]?.toLowerCase();
    const due = when === "today" ? today() : when === "tomorrow" ? addDays(today(), 1) : when === "next week" ? addDays(today(), 7) : when?.startsWith("on ") ? when.slice(3) : null;
    return { type: "confirm", title: `${due ? "Follow-up" : "Note"} on ${party.name}`, summary: [note[3], due ? `Due ${fmtDate(due)}` : "Logged now"], action: { command: "add_note", args: { partyType: party.type, partyId: party.id, summary: note[3], dueAt: due } } };
  }

  // --- Downtime: "log downtime on haas: spindle fault".
  const dt = text.match(/^(?:log |record )?(?:downtime|machine down|down)\s+(?:on|for)\s+(.+?)\s*:\s*(.+)$/i);
  if (dt) {
    const [a] = await db.select().from(assets).where(and(eq(assets.orgId, orgId), ilike(assets.name, `%${dt[1]}%`))).limit(1);
    if (!a) return help(`No machine like "${dt[1]}".`);
    return { type: "confirm", title: `Log downtime on ${a.name}`, summary: [dt[2], "Marks the machine down; use Maintenance to bring it back up"], action: { command: "downtime", args: { assetId: a.id, reason: dt[2] } } };
  }

  // --- Lookups.
  if (/^(anything (i|we) should know( about)?|what should (i|we) (know|worry about|look at)|(what('s| is) )?worth a look|flags?|what needs (my |our )?attention|anything (wrong|worrying))\??$/.test(lower)) {
    const flags = await flagsFor(db, orgId);
    if (!flags.length) return { type: "answer", title: "Nothing stands out", lines: ["No PO looks likely to be late, no job is running over its hours, no customer is paying more slowly and nothing is about to run out."], href: "/" };
    return { type: "answer", title: `${flags.length} thing${flags.length === 1 ? "" : "s"} worth a look`, rows: flags.map((f) => ({ label: f.title, detail: f.evidence, href: f.href })), href: "/" };
  }
  if (/^(late orders?|what('s| is) late|overdue orders?)$/.test(lower)) {
    const s = await todaySummary(db, orgId);
    return { type: "answer", title: `${s.late.length} late order${s.late.length === 1 ? "" : "s"}`, rows: s.late.slice(0, 12).map((o) => ({ label: o.number, detail: `${o.customerName} · promised ${fmtDate(o.promisedDate)} · ${money(Number(o.subtotal))}`, href: `/orders/${o.id}` })), href: "/orders" };
  }
  if (/^(shortages?|what to buy|what do we need to buy|what('s| is) short)$/.test(lower)) {
    const r = await shortageReport(db, orgId);
    return { type: "answer", title: `${r.length} item${r.length === 1 ? "" : "s"} to buy`, rows: r.slice(0, 12).map((x) => ({ label: x.sku, detail: `${x.name} · on hand ${fmtQty(x.onHand)}, demand ${fmtQty(x.demand)}, on order ${fmtQty(x.onOrder)} · buy ${x.buyFactor !== 1 ? qtyWords(x.buyQty, x.buyUom) : fmtQty(x.buyQty)}`, href: `/items/${x.itemId}` })), href: "/purchasing/shortages" };
  }
  const stockQ = lower.match(/^(?:stock|on hand|how many|how much|qty|quantity)(?:\s+(?:of|for|do we have of|is there of))?\s+(?:do we have\s+)?(?:of\s+)?([a-z0-9][a-z0-9\-_. ]+?)(?:\s+(?:do we have|in stock|on hand))?\??$/);
  if (stockQ) {
    const it = await findItem(db, orgId, stockQ[1]);
    if (!it) return help(`No item like "${stockQ[1]}".`);
    const [total, byLoc] = await Promise.all([onHand(db, orgId, it.id), stockByLocation(db, orgId, it.id)]);
    return { type: "answer", title: `${it.sku}: ${fmtQty(total)} ${it.uom} on hand`, lines: [it.name, ...byLoc.map((l) => `${l.code}${l.lotNumber ? ` lot ${l.lotNumber}` : ""}: ${fmtQty(l.onHand)}`), `Average cost ${money(Number(it.avgCost))}`], href: `/items/${it.id}` };
  }
  // A serial number: the job that made the unit, the revision it was built to, and where it went.
  const serialQ = lower.match(/^(?:where is\s+|where did\s+)?(?:serial|serial number|serial no\.?|s\/n|sn|unit)\s+(?:number\s+|no\.?\s+|#)?([a-z0-9][a-z0-9\-_./]*?)(?:\s+go)?\??$/);
  if (serialQ) {
    const found = (await listSerials(db, orgId, { q: serialQ[1], limit: 12 })).filter((u) => u.serial.toLowerCase().includes(serialQ[1]));
    if (!found.length) return help(`No serial number like "${serialQ[1].toUpperCase()}". Lots and certs lists them under Serial numbers.`);
    const exact = found.find((u) => u.serial.toLowerCase() === serialQ[1]) ?? (found.length === 1 ? found[0] : null);
    if (!exact) return { type: "answer", title: `${found.length} serial numbers like "${serialQ[1].toUpperCase()}"`, rows: found.map((u) => ({ label: u.serial, detail: `${u.sku} · ${u.state === "shipped" ? `shipped to ${u.customer}` : u.state === "packed" ? `packed on ${u.shipmentNumber}` : "on the shelf"}`, href: `/lots?from=serials&q=${encodeURIComponent(u.serial)}` })), href: `/lots?from=serials&q=${encodeURIComponent(serialQ[1])}` };
    return {
      type: "answer",
      title: `Serial ${exact.serial}: ${exact.sku}`,
      lines: [
        exact.name,
        exact.woNumber ? `Made on ${exact.woNumber}${exact.madeOn ? `, finished ${fmtDate(exact.madeOn)}` : ""}${exact.bomRev ? `, to BOM rev ${exact.bomRev}` : ""}.` : "",
        exact.state === "shipped" ? `Shipped to ${exact.customer} on ${exact.shipmentNumber}${exact.shippedAt ? `, ${fmtDate(exact.shippedAt)}` : ""}.` : exact.state === "packed" ? `Packed on ${exact.shipmentNumber} for ${exact.customer}, not shipped yet.` : "On the shelf.",
      ].filter(Boolean),
      rows: [
        ...(exact.woId ? [{ label: exact.woNumber ?? "Job", detail: "the job, with the parts and lots that went into it", href: `/work-orders/${exact.woId}` }] : []),
        ...(exact.shipmentId ? [{ label: exact.shipmentNumber ?? "Shipment", detail: "the shipment and its certificate", href: `/shipments/${exact.shipmentId}` }] : []),
      ],
      href: `/lots?from=serials&q=${encodeURIComponent(exact.serial)}`,
    };
  }
  // Clear to build: the jobs whose parts are all on the shelf today, and what the others wait for.
  if (/^(?:clear to build|what can (?:we|i) build(?: today| now)?|(?:which|what) jobs? (?:can|could) (?:we |i )?(?:build|start|kit)(?: today| now)?|kits?(?: to pick)?|ready to (?:build|kit))\??$/.test(lower)) {
    const { rows } = await clearToBuild(db, orgId);
    const todo = rows.filter((r) => r.kit !== "picked" && r.kit !== "nothing");
    const clear = todo.filter((r) => r.clear);
    const waiting = todo.filter((r) => !r.clear);
    return {
      type: "answer",
      title: `${clear.length} ${clear.length === 1 ? "job is" : "jobs are"} clear to build`,
      lines: [waiting.length ? `${waiting.length} more ${waiting.length === 1 ? "waits" : "wait"} on parts${waiting.some((r) => r.waiting.some((w) => w.suppliedBy)) ? ", some of them the customer's to send" : ""}.` : todo.length ? "Nothing is waiting on parts." : "No open job has a kit to pick."],
      rows: [
        ...clear.slice(0, 8).map((r) => ({ label: r.number, detail: `${r.sku} × ${fmtQty(r.qty)}${r.customer ? ` · ${r.customer}` : ""}${r.due ? ` · due ${fmtDate(r.due)}` : ""} · every part is here`, href: `/work-orders/${r.woId}/kit` })),
        ...waiting.slice(0, 6).map((r) => ({ label: r.number, detail: `${r.sku} × ${fmtQty(r.qty)} · waits for ${r.waiting.slice(0, 2).map((w) => `${w.sku} ${w.words}`).join("; ")}${r.waiting.length > 2 ? ` and ${r.waiting.length - 2} more` : ""}`, href: `/work-orders/${r.woId}/kit` })),
      ],
      href: "/work-orders/clear",
    };
  }
  // What customers are to send: their own parts that open jobs are short of.
  if (/^(?:waiting on (?:the )?customers?|what (?:are|is) (?:the )?customers? (?:to send|sending|short)|customer[- ]supplied(?: parts?)?(?: short)?|what do customers owe us in parts)\??$/.test(lower)) {
    const rows = await waitingOnCustomers(db, orgId);
    if (!rows.length) return { type: "answer", title: "Nothing is waiting on a customer", lines: ["Every part customers supply for open jobs is on the shelf."], href: "/work-orders/clear" };
    return { type: "answer", title: `${rows.length} ${rows.length === 1 ? "part" : "parts"} to come from customers`, rows: rows.slice(0, 12).map((r) => ({ label: r.sku, detail: `${r.customer} · ${qtyWords(r.short, r.uom)} still to come · ${r.jobs.map((j) => j.number).join(", ")}`, href: r.itemId ? `/items/${r.itemId}` : "/work-orders/clear" })), href: "/purchasing/shortages" };
  }
  // A heat or lot: where it came from, the jobs it went into and the shipments it left on.
  const lotQ = lower.match(/^(?:where did\s+)?(?:heat|lot|cert(?:s)? for|mill cert for|trace)\s+(?:number\s+|no\.?\s+|#)?([a-z0-9][a-z0-9\-_./]*?)(?:\s+go)?\??$/);
  if (lotQ) {
    const found = (await listLots(db, orgId, lotQ[1], 8)).filter((r) => r.lot.lotNumber.toLowerCase().includes(lotQ[1]));
    if (!found.length) return help(`No heat or lot like "${lotQ[1].toUpperCase()}". Lots and certs lists them all.`);
    if (found.length > 1) return { type: "answer", title: `${found.length} lots like "${lotQ[1].toUpperCase()}"`, rows: found.map((r) => ({ label: r.lot.lotNumber, detail: `${r.sku} · ${r.vendor ?? "made here"} · ${r.certs ? "cert on file" : "no cert"}`, href: `/lots/${r.lot.id}` })), href: `/lots?q=${encodeURIComponent(lotQ[1])}` };
    const story = await lotStory(db, orgId, found[0].lot.id);
    if (!story) return help("That lot is gone.");
    const held = story.onHand.reduce((n, h) => n + h.qty, 0);
    return {
      type: "answer",
      title: `${story.madeOn ? "Lot" : "Heat"} ${story.lot.lotNumber}: ${story.sku}`,
      lines: [
        story.vendor ? `From ${story.vendor}${story.receipt ? ` on ${story.receipt.poNumber}` : ""}: ${qtyWords(Number(story.lot.qtyReceived), story.uom)}, received ${fmtDate(story.lot.receivedAt)}.` : story.customer ? `${story.customer.name}'s own part: ${qtyWords(Number(story.lot.qtyReceived), story.uom)}, received ${fmtDate(story.lot.receivedAt)}. Off the books.` : story.madeOn ? `Made on ${story.madeOn.number}: ${qtyWords(Number(story.lot.qtyReceived), story.uom)}.` : `${qtyWords(Number(story.lot.qtyReceived), story.uom)}, counted in ${fmtDate(story.lot.receivedAt)}.`,
        story.certs.some((c) => c.kind === "cert" && c.current) ? "Mill cert on file." : story.madeOn || story.customer ? "" : "No mill cert on file.",
        `${held > 0 ? qtyWords(held, story.uom) : "None"} on the shelf. Used on ${story.jobs.length} job${story.jobs.length === 1 ? "" : "s"}, left on ${story.shipments.length} shipment${story.shipments.length === 1 ? "" : "s"}.`,
      ].filter(Boolean),
      rows: [
        ...story.jobs.slice(0, 6).map((j) => ({ label: j.number, detail: `${j.sku} · used ${qtyWords(j.qty, story.uom)}`, href: `/work-orders/${j.woId}` })),
        ...story.shipments.slice(0, 6).map((x) => ({ label: x.number, detail: `${x.customer} · ${x.sku}${x.shippedAt ? ` · ${fmtDate(x.shippedAt)}` : ""}`, href: `/shipments/${x.id}` })),
      ],
      href: `/lots/${story.lot.id}`,
    };
  }
  // A repeat part: what it sold for and how its last job ran against the estimate.
  const histQ = lower.match(/^(?:history|last price|last time|last job|what did we (?:charge|sell it|get))(?:\s+(?:of|for|on))?\s+([a-z0-9][a-z0-9\-_. ]*?)(?:\s+last time)?\??$/);
  if (histQ) {
    const it = await findItem(db, orgId, histQ[1]);
    if (!it) return help(`No item like "${histQ[1]}".`);
    const h = (await partHistories(db, orgId, [it.id]))[it.id];
    const sale = h?.lastSale;
    const job = h?.lastJob;
    const v = job ? hoursVariance(job) : null;
    return {
      type: "answer",
      title: `${it.sku}: ${sale ? `last sold at ${money(sale.unitPrice)}` : "not sold yet"}`,
      lines: [
        sale ? `To ${sale.customer}: ${money(sale.unitPrice)} each for ${fmtQty(sale.qty)} on ${sale.number}, ${fmtDate(sale.date)}.` : `${it.name} has not been on an order.`,
        job ? `Last job ${job.number}, ${fmtQty(job.qty)} made: estimated ${fmtQty(job.estHours)} h, took ${fmtQty(job.actualHours)} h${v ? ` (${v})` : ""}.` : "No finished job yet.",
        ...(job?.steps.filter((x) => x.est || x.actual).map((x) => `${x.name}: ${fmtQty(x.est)} h estimated, ${fmtQty(x.actual)} h clocked`) ?? []),
      ],
      rows: h ? Object.values(h.byCustomer).filter((x) => x !== sale).map((x) => ({ label: x.customer, detail: `${money(x.unitPrice)} for ${fmtQty(x.qty)} on ${x.number}, ${fmtDate(x.date)}`, href: `/orders/${x.orderId}` })) : [],
      href: `/items/${it.id}`,
    };
  }
  if (/^(open pos?|open purchase orders?|what('s| is) on order)(\s+(?:from|for|with)\s+(.+))?$/.test(lower)) {
    const vn = lower.match(/(?:from|for|with)\s+(.+)$/)?.[1];
    const vendor = vn ? await findVendor(db, orgId, vn) : null;
    if (vn && !vendor) return help(`No vendor like "${vn}".`);
    const rows = await db
      .select({ po: purchaseOrders, vendorName: vendors.name })
      .from(purchaseOrders)
      .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
      .where(and(eq(purchaseOrders.orgId, orgId), inArray(purchaseOrders.status, [...PO_OPEN_STATUSES]), vendor ? eq(purchaseOrders.vendorId, vendor.id) : undefined))
      .orderBy(asc(purchaseOrders.expectedDate));
    return { type: "answer", title: `${rows.length} open PO${rows.length === 1 ? "" : "s"}${vendor ? ` from ${vendor.name}` : ""}`, rows: rows.slice(0, 12).map((r) => ({ label: r.po.number, detail: `${r.vendorName} · expected ${fmtDate(r.po.expectedDate)} · ${r.po.status.replaceAll("_", " ")} · ${money(Number(r.po.subtotal))}`, href: `/purchasing/${r.po.id}` })), href: vendor ? `/purchasing?vendorId=${vendor.id}&status=open` : "/purchasing?status=open" };
  }
  if (/^(late (pos|purchase orders|deliveries|from vendors)|what('s| is) late from vendors)$/.test(lower)) {
    const rows = await latePoLines(db, orgId, today());
    return { type: "answer", title: `${rows.length} late PO line${rows.length === 1 ? "" : "s"}`, rows: rows.slice(0, 12).map((r) => ({ label: r.po.number, detail: `${r.vendorName} · ${r.sku ?? r.line.description} · ${fmtQty(Number(r.line.qty) - Number(r.line.qtyReceived) - Number(r.line.qtyCancelled))} open · needed ${fmtDate(r.line.expectedDate) || "no date"}`, href: `/purchasing/${r.po.id}` })), href: "/purchasing?status=open" };
  }
  if (/^(overdue invoices?|who owes us|receivables|ar|what('s| is) overdue|aging)$/.test(lower)) {
    const a = await arAging(db, orgId);
    const b = a.buckets;
    return { type: "answer", title: `${money(b.total)} open receivables`, lines: [`Current ${money(b.current)} · 1–30 ${money(b.d1_30)} · 31–60 ${money(b.d31_60)} · 61–90 ${money(b.d61_90)} · over 90 ${money(b.over90)}`], rows: a.rows.filter((r) => r.dueDate < today()).slice(0, 10).map((r) => ({ label: r.number, detail: `${r.customerName} · due ${fmtDate(r.dueDate)} · ${money(r.open)}`, href: `/invoices/${r.id}` })), href: "/invoices?status=issued" };
  }
  if (/^(bills due|what do we owe|payables|ap)$/.test(lower)) {
    const a = await apAging(db, orgId);
    return { type: "answer", title: `${money(a.buckets.total)} open payables`, rows: a.rows.slice(0, 10).map((r) => ({ label: r.number, detail: `${r.vendorName} · due ${fmtDate(r.dueDate)} · ${money(r.open)}`, href: `/bills/${r.id}` })), href: "/bills" };
  }
  if (/^(cash|how much cash|cash balance|bank balance)$/.test(lower)) {
    const c = await balanceOfSubtype(db, orgId, "cash");
    return { type: "answer", title: `Cash per the ledger: ${money(c)}`, href: "/books/reports" };
  }
  if (/^(stop (the |my )?timer|clock out|stop work)$/.test(lower)) {
    const emp = await myEmployee(db, ctx);
    const running = (await runningTimers(db, orgId)).filter((r) => !emp || r.t.employeeId === emp.id);
    if (!running.length) return { type: "answer", title: "No timer running", lines: ["Start one from a project, or say: start timer on PRJ-00003."] };
    return { type: "confirm", title: `Stop ${running.length === 1 ? "the timer" : `${running.length} timers`}`, summary: running.map((r) => `${r.employeeName} on ${r.projectNumber} ${r.projectName}`), action: { command: "stop_timers", args: { ids: running.map((r) => r.t.id) } } };
  }
  if ((modes.stock || modes.sellOnline) && /^(what(?:'s| is) (?:on )?back ?order(?:ed)?|what can(?:'t|not) (?:we|i) ship|short orders?|waiting (?:for|on) stock)$/.test(lower)) {
    const b = await backorders(db, orgId);
    if (!b.lines.length) return { type: "answer", title: "Nothing on backorder", lines: ["Every confirmed order line can ship from the shelf."], href: "/orders/backorders" };
    return {
      type: "answer",
      title: `${b.lines.length} line${b.lines.length === 1 ? "" : "s"} on backorder`,
      rows: b.lines.slice(0, 12).map((l) => ({
        label: l.orderNumber,
        detail: `${l.customerName} · ${fmtQty(l.short)} × ${l.sku} short · ${l.incoming[0] ? `${l.incoming[0].number} ${l.incoming[0].late ? "late since" : "due"} ${l.incoming[0].date ? fmtDate(l.incoming[0].date) : "no date"}` : "nothing on order"}`,
        href: `/orders/${l.orderId}`,
      })),
      href: "/orders/backorders",
    };
  }
  if (modes.make && /^(wip|what('s| is) in wip|what('s| is) on the floor|work in progress)$/.test(lower)) {
    const w = await wipByJob(db, orgId);
    return {
      type: "answer",
      title: `${money(w.jobsTotal)} in ${w.jobs.length} open job${w.jobs.length === 1 ? "" : "s"}`,
      lines: Math.abs(w.notTied) >= 0.005 ? [`Plus ${money(w.notTied)} posted to Work in Process by hand`] : undefined,
      rows: w.jobs.slice(0, 12).map((j) => ({ label: j.number, detail: `${j.sku} · ${fmtQty(j.qtyComplete)} of ${fmtQty(j.qty)} · ${money(j.balance)}`, href: `/books/wip?job=${j.woId}` })),
      href: "/books/wip",
    };
  }
  if (/^(web orders|online orders|orders from (the web|outside|shopify|the portal|the api)|new orders from outside|shopify orders)$/.test(lower)) {
    const rows = await ordersFromOutside(db, orgId);
    if (!rows.length) return { type: "answer", title: "No orders from outside waiting", lines: ["Orders from the order page, Shopify, the portal and the API show here until they are confirmed."], href: "/settings/connections" };
    return {
      type: "answer",
      title: `${rows.length} order${rows.length === 1 ? "" : "s"} from outside to confirm`,
      rows: rows.slice(0, 12).map((o) => ({ label: o.number, detail: `${o.customer} · from ${SOURCE_WORDS[o.source] ?? o.source}${o.customerPo ? ` · ${o.customerPo}` : ""}`, href: `/orders/${o.id}` })),
      href: "/orders?status=draft",
    };
  }
  const forAccountant = lower.match(/^(?:export|send|download)\s+(?:the\s+)?(january|february|march|april|may|june|july|august|september|october|november|december|last month|this month)(?:\s+(\d{4}))?\s+(?:for|to)\s+(?:the|my|our)\s+accountant$/);
  if (forAccountant) {
    const names = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const now = today();
    let ym: string;
    if (forAccountant[1] === "this month") ym = now.slice(0, 7);
    else if (forAccountant[1] === "last month") ym = addDays(`${now.slice(0, 7)}-01`, -1).slice(0, 7);
    else {
      const m = names.indexOf(forAccountant[1]) + 1;
      const y = forAccountant[2] ? Number(forAccountant[2]) : m <= Number(now.slice(5, 7)) ? Number(now.slice(0, 4)) : Number(now.slice(0, 4)) - 1;
      ym = `${y}-${String(m).padStart(2, "0")}`;
    }
    return { type: "navigate", href: `/books/accountant?month=${ym}`, label: `The ${ym} journal for your accountant` };
  }
  if (keepsStock(modes) && /^(count accuracy|inventory accuracy|how accurate is (the )?(stock|inventory)|accuracy)$/.test(lower)) {
    const places = await accuracyByLocation(db, orgId, addDays(today(), -90));
    const lines = places.reduce((n, p) => n + p.lines, 0);
    const right = places.reduce((n, p) => n + p.right, 0);
    if (!lines) return { type: "answer", title: "No counts posted in 90 days", lines: ["Start one: count what is due."], href: "/inventory/counts" };
    return { type: "answer", title: `${Math.round((right / lines) * 100)}% of counted lines right, 90 days`, rows: places.map((p) => ({ label: p.location, detail: `${p.locationName} · ${p.right} of ${p.lines} right · ${p.pct === null ? "" : `${Math.round(p.pct)}%`}` })), href: "/inventory/counts" };
  }
  if (keepsStock(modes) && /^(what('s| is) due (for|to) (count|counting)|due for counting|counts? due)$/.test(lower)) {
    const due = await dueForCounting(db, orgId);
    const named = due.length ? await db.select({ id: items.id, sku: items.sku, name: items.name }).from(items).where(inArray(items.id, due.slice(0, 12).map((d) => d.itemId))) : [];
    return {
      type: "answer",
      title: `${due.length} product${due.length === 1 ? "" : "s"} due for counting`,
      rows: due.slice(0, 12).map((d) => {
        const it = named.find((x) => x.id === d.itemId);
        return { label: it?.sku ?? "", detail: `${it?.name ?? ""} · class ${d.cls} · ${d.lastAt ? `last counted ${fmtDate(d.lastAt)}` : "never counted"}`, href: `/items/${d.itemId}` };
      }),
      href: "/inventory/counts",
    };
  }
  const countIt = keepsStock(modes) ? lower.match(/^(?:start (?:a )?count(?: of)?|count)\s+(what(?:'s| is) due|class ([abc])|(.+))$/) : null;
  if (countIt) {
    if (countIt[1].startsWith("what")) return { type: "confirm", title: "Start a count of what is due", summary: ["Up to 25 lines, A products first, blind"], action: { command: "start_count", args: { kind: "due" } } };
    if (countIt[2]) return { type: "confirm", title: `Count class ${countIt[2].toUpperCase()}`, summary: ["Every product in the class, everywhere it is kept, blind"], action: { command: "start_count", args: { kind: "class", abcClass: countIt[2].toUpperCase() } } };
    const [loc] = await db.select().from(locations).where(and(eq(locations.orgId, orgId), sql`lower(${locations.code}) = ${countIt[3].trim()}`));
    if (loc) return { type: "confirm", title: `Count ${loc.code}`, summary: [`Everything on the book at ${loc.name}, blind`], action: { command: "start_count", args: { kind: "location", locationId: loc.id } } };
  }
  if (modes.serve && /^(unbilled|what can (i|we) (invoice|bill)|ready to (invoice|bill)|wip)$/.test(lower)) {
    const rows = (await listProjects(db, orgId, { status: "open" })).filter((r) => r.p.billing === "tm" && r.s.unbilled > 0).sort((a, b) => b.s.unbilled - a.s.unbilled);
    const total = rows.reduce((n, r) => n + r.s.unbilled, 0);
    return { type: "answer", title: `${money(total)} unbilled on ${rows.length} project${rows.length === 1 ? "" : "s"}`, rows: rows.slice(0, 12).map((r) => ({ label: r.p.number, detail: `${r.p.name} · ${r.customerName} · ${money(r.s.unbilled)}`, href: `/projects/${r.p.id}` })), href: "/time" };
  }
  if (modes.serve && /^(open projects?|projects? status|active projects?|over budget)$/.test(lower)) {
    const rows = await listProjects(db, orgId, { status: "open" });
    const shown = /over budget/.test(lower) ? rows.filter((r) => (r.s.budgetUsedPct ?? 0) > 100 || (r.s.hoursUsedPct ?? 0) > 100) : rows;
    return { type: "answer", title: `${shown.length} ${/over budget/.test(lower) ? "over budget" : "open"} project${shown.length === 1 ? "" : "s"}`, rows: shown.slice(0, 12).map((r) => ({ label: r.p.number, detail: `${r.p.name} · ${r.customerName} · ${fmtQty(r.s.hours)} h${r.s.budgetUsedPct !== null ? ` · ${r.s.budgetUsedPct.toFixed(0)}% of budget` : ""}${r.p.dueDate ? ` · due ${fmtDate(r.p.dueDate)}` : ""}`, href: `/projects/${r.p.id}` })), href: "/projects" };
  }
  if (modes.serve && /^(hours|hours this week|time this week|who worked)$/.test(lower)) {
    const from = addDays(today(), -((new Date(`${today()}T12:00:00Z`).getUTCDay() + 6) % 7));
    const rows = await timesheet(db, orgId, { from, to: addDays(from, 6) });
    const by = new Map<string, number>();
    for (const r of rows) by.set(r.employeeName, (by.get(r.employeeName) ?? 0) + Number(r.t.hours));
    const total = rows.reduce((n, r) => n + Number(r.t.hours), 0);
    return { type: "answer", title: `${fmtQty(total)} hours this week`, rows: [...by.entries()].sort((a, b) => b[1] - a[1]).map(([name, h]) => ({ label: name, detail: `${fmtQty(h)} h` })), href: "/time" };
  }
  if (/^(summary|today|how are we doing|status)$/.test(lower)) {
    const s = await todaySummary(db, orgId);
    const lines: string[] = [];
    if (modes.serve) {
      const rows = await listProjects(db, orgId, { status: "open" });
      const ub = rows.reduce((n, r) => n + (r.p.billing === "tm" ? r.s.unbilled : 0), 0);
      lines.push(`${rows.length} open projects, ${money(ub)} unbilled`);
    }
    if (modes.make || modes.stock || modes.sellOnline) lines.push(`${s.late.length} late orders, ${s.dueThisWeek.length} due this week, backlog ${money(s.backlog)}`);
    if (modes.make || modes.stock || modes.sellOnline) lines.push(`${s.shortages.length} items short${modes.make ? `, ${s.clockedIn} people clocked in` : ""}`);
    lines.push(`Cash ${money(s.cash)} · receivables ${money(s.arOpen)} (${money(s.arOverdue)} overdue) · payables ${money(s.apOpen)}`);
    if ((modes.make || modes.stock || modes.sellOnline) && s.otd.pct !== null) lines.push(`On-time delivery ${s.otd.pct.toFixed(0)}% over 30 days`);
    return { type: "answer", title: `Today, ${fmtDate(s.date)}`, lines, href: "/" };
  }
  // --- The schedule: when something could ship, what will be late, what each work center runs next.
  if (modes.make) {
    // "when can we ship 25 CR-4410", "ship date for CR-4410 x 25", "lead time for 100 of TSN-12"
    const ask = lower.match(/^(?:when (?:can|could|would|will) (?:we |i |you )?(?:ship|deliver|make|have)|ship date for|lead time (?:for|on)|how long for)\s+(.+?)\??$/);
    if (ask) {
      const what = ask[1].replace(/\s+(?:if (?:we|i) (?:start|order(?:ed)?) (?:it )?today|today|by)$/, "").trim();
      const m = what.match(/^(\d[\d,]*(?:\.\d+)?)\s*(?:x|×|of|pcs?(?: of)?|pieces?(?: of)?|ea(?: of)?)?\s+(.+)$/) ?? what.match(/^(.+?)\s*(?:x|×)\s*(\d[\d,]*(?:\.\d+)?)$/);
      const qty = m ? Number((/^\d/.test(m[1]) ? m[1] : m[2]).replace(/,/g, "")) : 1;
      const needle = m ? (/^\d/.test(m[1]) ? m[2] : m[1]) : what;
      const it = await findItem(db, orgId, needle.replace(/^(?:of|the)\s+/, ""));
      if (!it) return help(`No part like "${needle}". Try: when can we ship 25 ${businessType === "machining" ? "CR-4410" : "KIT-ROBOT-ARM"}`, modes);
      const d = await shipDates(db, orgId, [{ key: "ask", label: it.sku, qty, itemId: it.id }]);
      const line = d.lines[0];
      if (!line) return { type: "answer", title: `${it.sku} has nothing to make or ship`, lines: ["It is a service, or it has no routing and no stock."], href: `/items/${it.id}` };
      return {
        type: "answer",
        title: `${it.sku} × ${fmtQty(qty)} could ship ${fmtDay(line.shipOn)}`,
        lines: [`${line.days === 0 ? "Today" : `${line.days} ${line.days === 1 ? "day" : "days"} from today`}, if it were ordered now.`, shipDateWords(line)],
        href: "/schedule",
      };
    }
    if (/^(late jobs?|jobs? (?:running |that (?:are|will be) )?late|what (?:will|is going to) be late|which jobs? (?:are|will be) late|jobs? (?:that )?(?:will )?miss(?:ing)? (?:its|their) dates?)\??$/.test(lower)) {
      const late = (await loadSchedule(db, orgId)).jobs.filter((j) => j.daysLate > 0).sort((x, y) => y.daysLate - x.daysLate);
      if (!late.length) return { type: "answer", title: "No job will be late", lines: ["As scheduled, every open job is done by its due date."], href: "/schedule" };
      return {
        type: "answer",
        title: `${late.length} ${late.length === 1 ? "job" : "jobs"} will miss ${late.length === 1 ? "its date" : "their dates"}`,
        rows: late.slice(0, 12).map((j) => ({ label: j.number, detail: `${j.sku} × ${fmtQty(j.qty)}${j.order ? ` · ${j.order.customer}` : ""} · due ${fmtDay(j.due)}, done ${fmtDay(j.finishOn)}: ${j.daysLate} ${j.daysLate === 1 ? "day" : "days"} late · ${jobWords(j)}`, href: `/work-orders/${j.woId}` })),
        href: "/schedule",
      };
    }
    const sched = lower.match(/^(?:schedule|load|what(?:'s| is) (?:on the schedule|next|running)|next(?: jobs?| up)?|queue)(?:\s+(?:for|at|on)\s+(?:the\s+)?(.+?))?\??$/);
    if (sched) {
      const s = await loadSchedule(db, orgId);
      const wcName = sched[1];
      const span = (r: { step: { startOn: string; endOn: string; status: string } }) => (r.step.status === "in_progress" ? "running" : r.step.startOn === r.step.endOn ? dayWords(r.step.endOn, s.today) : `${dayWords(r.step.startOn, s.today)} to ${fmtDay(r.step.endOn)}`);
      if (wcName) {
        const sel = s.centers.filter((c) => c.name.toLowerCase().includes(wcName) || c.code.toLowerCase().includes(wcName) || wcName.includes(c.code.toLowerCase()));
        if (!sel.length) return help(`No work center like "${wcName}".`, modes);
        const c = sel[0];
        if (!c.next.length) return { type: "answer", title: `${c.name} has nothing queued`, href: "/schedule" };
        return {
          type: "answer",
          title: `${c.name}: ${c.next.length} ${c.next.length === 1 ? "step" : "steps"}, ${fmtQty(Math.round(c.loadHours * 10) / 10)} h, clear ${dayWords(c.freeOn, s.today)}`,
          rows: c.next.slice(0, 12).map((r, i) => ({ label: `${i + 1}. ${r.job.number}`, detail: `${r.job.sku} · ${r.step.name} · ${span(r)}${r.note ? ` · ${r.note}` : ""}${r.job.daysLate > 0 ? ` · ${r.job.daysLate} d late` : ""}`, href: `/work-orders/${r.job.woId}` })),
          href: "/schedule",
        };
      }
      const busy = s.centers.filter((c) => c.next.length);
      const late = s.jobs.filter((j) => j.daysLate > 0).length;
      return {
        type: "answer",
        title: `${s.jobs.length} open ${s.jobs.length === 1 ? "job" : "jobs"}, ${late ? `${late} will be late` : "none late"}`,
        rows: busy.map((c) => ({ label: c.name, detail: `next ${c.next[0].job.number} ${c.next[0].step.name} (${span(c.next[0])}) · ${c.next.length} ${c.next.length === 1 ? "step" : "steps"}, ${fmtQty(Math.round(c.loadHours * 10) / 10)} h · clear ${dayWords(c.freeOn, s.today)}` })),
        href: "/schedule",
      };
    }
  }
  if (/^(gauges? due|calibration due|what needs calibrat)/.test(lower)) {
    const rows = await db.select().from(gauges).where(and(eq(gauges.orgId, orgId), sql`${gauges.nextDueAt} <= ${addDays(today(), 30)}`)).orderBy(asc(gauges.nextDueAt));
    return { type: "answer", title: `${rows.length} gauge${rows.length === 1 ? "" : "s"} due within 30 days`, rows: rows.map((g) => ({ label: g.name, detail: `${g.serial ?? ""} · due ${fmtDate(g.nextDueAt)}` })), href: "/quality/gauges" };
  }
  if (/^(pm due|maintenance due|what maintenance is due|pms? due)$/.test(lower)) {
    const rows = await db.select({ t: maintenanceTasks, asset: assets.name }).from(maintenanceTasks).innerJoin(assets, eq(assets.id, maintenanceTasks.assetId)).where(and(eq(maintenanceTasks.orgId, orgId), sql`${maintenanceTasks.nextDueAt} <= ${addDays(today(), 14)}`)).orderBy(asc(maintenanceTasks.nextDueAt));
    return { type: "answer", title: `${rows.length} maintenance task${rows.length === 1 ? "" : "s"} due within 14 days`, rows: rows.map((r) => ({ label: r.asset, detail: `${r.t.name} · due ${fmtDate(r.t.nextDueAt)}` })), href: "/maintenance" };
  }
  if (/^(open ncrs?|ncrs? open|quality issues)$/.test(lower)) {
    const rows = await db.select().from(ncrs).where(and(eq(ncrs.orgId, orgId), eq(ncrs.status, "open"))).orderBy(desc(ncrs.createdAt));
    return { type: "answer", title: `${rows.length} open NCR${rows.length === 1 ? "" : "s"}`, rows: rows.slice(0, 10).map((n) => ({ label: n.number, detail: `${n.source} · ${n.description.slice(0, 80)}` })), href: "/quality/ncrs" };
  }
  if (/^(who('s| is) clocked in|who is working|on the floor)$/.test(lower)) {
    const rows = await db.select({ emp: employees.name, op: workOrderOperations.name, wo: workOrders.number, since: laborEntries.startedAt }).from(laborEntries).innerJoin(employees, eq(employees.id, laborEntries.employeeId)).innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId)).innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId)).where(and(eq(laborEntries.orgId, orgId), sql`${laborEntries.endedAt} is null`));
    return { type: "answer", title: `${rows.length} clocked in`, rows: rows.map((r) => ({ label: r.emp, detail: `${r.wo} · ${r.op} · since ${new Date(r.since).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` })), href: "/shop-floor" };
  }

  // --- A number question: "sales by customer this quarter", "hours by project in November".
  const numbers = parseSummary(text, today());
  if (numbers && "problem" in numbers) return help(numbers.problem, modes);
  if (numbers) {
    const summary = await summarize(db, orgId, numbers);
    return { type: "figure", summary, name: summary.title.replace(/ \(.*\)$/, "") };
  }

  // --- Find a customer / vendor / item by name.
  const find = lower.match(/^(?:find|search|lookup|look up|customer|vendor|supplier|item|part|sku)\s+(.+)$/);
  if (find) {
    const needle = find[1];
    const [cs, vs, is] = await Promise.all([
      db.select({ id: customers.id, name: customers.name, code: customers.code }).from(customers).where(and(eq(customers.orgId, orgId), or(ilike(customers.name, `%${needle}%`), ilike(customers.code, `%${needle}%`)))).limit(5),
      db.select({ id: vendors.id, name: vendors.name, code: vendors.code }).from(vendors).where(and(eq(vendors.orgId, orgId), or(ilike(vendors.name, `%${needle}%`), ilike(vendors.code, `%${needle}%`)))).limit(5),
      db.select({ id: items.id, name: items.name, sku: items.sku }).from(items).where(and(eq(items.orgId, orgId), or(ilike(items.name, `%${needle}%`), ilike(items.sku, `%${needle}%`)))).limit(5),
    ]);
    const rows = [...cs.map((c) => ({ label: c.name, detail: `customer ${c.code}`, href: `/customers/${c.id}` })), ...vs.map((v) => ({ label: v.name, detail: `vendor ${v.code}`, href: `/vendors/${v.id}` })), ...is.map((i) => ({ label: i.sku, detail: i.name, href: `/items/${i.id}` }))];
    if (rows.length === 1) return { type: "navigate", href: rows[0].href, label: rows[0].label };
    if (rows.length) return { type: "answer", title: `${rows.length} matches for "${needle}"`, rows };
    return help(`Nothing matches "${needle}".`);
  }

  // Bare name of a customer/vendor/item (e.g. "helix", "sa-bracket-l").
  const bare = await findAny(db, orgId, lower);
  if (bare) return { type: "navigate", href: bare.href, label: bare.label };

  // --- Language model fallback, when configured: it rephrases once, into words the lines above understand.
  const llm = opts.model === false ? null : await llmInterpret(text, page, here);
  if (llm) return interpret(db, ctx, llm, page, { model: false });
  return help(`I didn't understand "${text}".`, modes);
}


async function findItem(db: DbOrTx, orgId: string, needle: string) {
  const n = needle.trim();
  const [exact] = await db.select().from(items).where(and(eq(items.orgId, orgId), ilike(items.sku, n))).limit(1);
  if (exact) return exact;
  const [like] = await db.select().from(items).where(and(eq(items.orgId, orgId), or(ilike(items.sku, `%${n}%`), ilike(items.name, `%${n}%`)))).orderBy(asc(items.sku)).limit(1);
  return like ?? null;
}
async function findVendor(db: DbOrTx, orgId: string, needle: string) {
  const [v] = await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(and(eq(vendors.orgId, orgId), or(ilike(vendors.name, `%${needle.trim()}%`), ilike(vendors.code, `%${needle.trim()}%`)))).limit(1);
  return v ?? null;
}
/** The person asking, as an employee: linked by user, else by name. */
async function myEmployee(db: DbOrTx, ctx: Ctx) {
  const rows = await db.select().from(employees).where(and(eq(employees.orgId, ctx.orgId), eq(employees.active, true)));
  return rows.find((e) => e.userId === ctx.userId) ?? rows.find((e) => e.name === ctx.session.user.name) ?? null;
}
async function findEmployee(db: DbOrTx, orgId: string, needle: string) {
  const n = needle.trim();
  const [e] = await db.select().from(employees).where(and(eq(employees.orgId, orgId), eq(employees.active, true), or(ilike(employees.name, `%${n}%`), ilike(employees.badge, n)))).limit(1);
  return e ?? null;
}
async function findParty(db: DbOrTx, orgId: string, needle: string): Promise<{ type: "customer" | "vendor" | "lead"; id: string; name: string } | null> {
  const n = `%${needle.trim()}%`;
  const [c] = await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.orgId, orgId), ilike(customers.name, n))).limit(1);
  if (c) return { type: "customer", ...c };
  const [v] = await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(and(eq(vendors.orgId, orgId), ilike(vendors.name, n))).limit(1);
  if (v) return { type: "vendor", ...v };
  const { leads } = await import("@/lib/db/schema");
  const [l] = await db.select({ id: leads.id, name: leads.company }).from(leads).where(and(eq(leads.orgId, orgId), ilike(leads.company, n))).limit(1);
  return l ? { type: "lead", ...l } : null;
}
async function findAny(db: DbOrTx, orgId: string, needle: string) {
  if (needle.length < 3 || needle.includes(" ") && needle.split(" ").length > 4) return null;
  const n = `%${needle}%`;
  const [c] = await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.orgId, orgId), ilike(customers.name, n))).limit(2);
  if (c) return { href: `/customers/${c.id}`, label: c.name };
  const [v] = await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(and(eq(vendors.orgId, orgId), ilike(vendors.name, n))).limit(2);
  if (v) return { href: `/vendors/${v.id}`, label: v.name };
  const [i] = await db.select({ id: items.id, sku: items.sku }).from(items).where(and(eq(items.orgId, orgId), ilike(items.sku, n))).limit(2);
  if (i) return { href: `/items/${i.id}`, label: i.sku };
  return null;
}

/** Suggestions that fit what the company does. */
function suggestionsFor(m: Modes): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [{ label: "Anything I should know", text: "anything I should know" }];
  if (m.serve) out.push({ label: "Unbilled work", text: "unbilled" }, { label: "Open projects", text: "open projects" }, { label: "Hours this week", text: "hours this week" }, { label: "Log time", text: "log 2 hours on PRJ-00001" });
  if (m.make || m.stock || m.sellOnline) out.push({ label: "Late orders", text: "late orders" });
  if ((m.stock || m.sellOnline) && !m.make) out.push({ label: "On backorder", text: "what's on backorder" });
  if (m.make) out.push({ label: "Late jobs", text: "late jobs" }, { label: "What is in WIP", text: "wip" });
  if (m.make || m.stock) out.push({ label: "Count accuracy", text: "count accuracy" });
  if (m.make || m.stock || m.sellOnline) out.push({ label: "What to buy", text: "what to buy" });
  out.push({ label: "Did we make money", text: m.serve && !m.make && !m.stock ? "what did we make on PRJ-00001" : "what did we make on SO-00057" });
  out.push({ label: "Who owes us", text: "who owes us" }, { label: "Bills due", text: "bills due" }, { label: "Cash", text: "cash" }, { label: "How do I…", text: m.serve ? "how do I invoice a project" : "how do I receive a delivery" });
  return out.slice(0, 10);
}

function help(message = "Try one of these.", modes?: Modes): AssistantResult {
  if (modes) return { type: "help", message, suggestions: suggestionsFor(modes) };
  return {
    type: "help",
    message,
    suggestions: [
      { label: "Late orders", text: "late orders" },
      { label: "What to buy", text: "what to buy" },
      { label: "Stock of a part", text: "stock SA-BRACKET-L" },
      { label: "Who owes us", text: "who owes us" },
      { label: "Create POs for shortages", text: "create POs for shortages" },
      { label: "Make 10 of an item", text: "make 10 KIT-ROBOT-ARM" },
      { label: "Open a document", text: "SO-00057" },
      { label: "How do I…", text: "how do I receive a delivery" },
      { label: "Follow-up on a customer", text: "follow up with Helix tomorrow: confirm delivery date" },
    ],
  };
}

async function receiveConfirm(db: DbOrTx, ctx: Ctx, poId: string): Promise<AssistantResult> {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.orgId, ctx.orgId)));
  if (!po) return help("PO not found.");
  if (!(PO_OPEN_STATUSES as readonly string[]).includes(po.status)) return help(`${po.number} is ${po.status.replaceAll("_", " ")}.`);
  const { purchaseOrderLines } = await import("@/lib/db/schema");
  const lines = await db.select({ l: purchaseOrderLines, sku: items.sku }).from(purchaseOrderLines).leftJoin(items, eq(items.id, purchaseOrderLines.itemId)).where(eq(purchaseOrderLines.poId, po.id));
  const open = lines.filter(({ l }) => l.lineType === "item" && Number(l.qty) - Number(l.qtyReceived) - Number(l.qtyCancelled) > 0);
  if (!open.length) return help(`Nothing left to receive on ${po.number}.`);
  // Material kept by lot is received on the PO itself, where the heat numbers and certs go in.
  const tracked = await linesWithoutLot(db, ctx.orgId, po.id, open.map(({ l }) => ({ poLineId: l.id, qty: 1 })));
  if (tracked.length) return { type: "navigate", href: `/purchasing/${po.id}`, label: `${tracked.join(", ")} ${tracked.length > 1 ? "are" : "is"} kept by lot: receive ${po.number} on its page, with the heat numbers` };
  const [loc] = await db.select().from(locations).where(and(eq(locations.orgId, ctx.orgId), eq(locations.type, "stock"), eq(locations.active, true))).orderBy(asc(locations.code)).limit(1);
  if (!loc) return help("No stock location set up.");
  return {
    type: "confirm",
    title: `Receive ${po.number} in full`,
    summary: [...open.map(({ l, sku }) => `${Number(l.stockFactor) !== 1 && l.uom ? qtyWords(Number(l.qty) - Number(l.qtyReceived) - Number(l.qtyCancelled), l.uom) : fmtQty(Number(l.qty) - Number(l.qtyReceived) - Number(l.qtyCancelled))} × ${sku}`), `Into ${loc.code} at PO cost; posts inventory and accrued purchases`],
    action: { command: "receive_po", args: { poId: po.id, locationId: loc.id } },
  };
}

async function shipConfirm(db: DbOrTx, ctx: Ctx, orderId: string, invoice: boolean): Promise<AssistantResult> {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, ctx.orgId)));
  if (!o) return help("Order not found.");
  const { salesOrderLines } = await import("@/lib/db/schema");
  const lines = await db.select({ l: salesOrderLines, sku: items.sku }).from(salesOrderLines).innerJoin(items, eq(items.id, salesOrderLines.itemId)).where(eq(salesOrderLines.orderId, o.id));
  const open = lines.filter(({ l }) => Number(l.qty) - Number(l.qtyShipped) - Number(l.qtyCancelled) > 0);
  if (!open.length) return help(`Nothing open to ship on ${o.number}.`);
  const [loc] = await db.select().from(locations).where(and(eq(locations.orgId, ctx.orgId), inArray(locations.type, ["stock", "shipping", "staging"]), eq(locations.active, true))).orderBy(asc(locations.code)).limit(1);
  if (!loc) return help("No stock location set up.");
  const short: string[] = [];
  for (const { l, sku } of open) {
    const have = await onHand(db, ctx.orgId, l.itemId);
    const need = Number(l.qty) - Number(l.qtyShipped) - Number(l.qtyCancelled);
    if (have < need) short.push(`${sku}: need ${fmtQty(need)}, have ${fmtQty(have)}`);
  }
  if (short.length) return { type: "answer", title: `${o.number} cannot ship in full`, lines: short, href: `/orders/${o.id}` };
  return {
    type: "confirm",
    title: `Ship ${o.number} in full${invoice ? " and invoice" : ""}`,
    summary: [...open.map(({ l, sku }) => `${fmtQty(Number(l.qty) - Number(l.qtyShipped) - Number(l.qtyCancelled))} × ${sku}`), `From ${loc.code}; stock leaves at average cost${invoice ? ", invoice at order prices" : ""}`],
    action: { command: "ship_order", args: { orderId: o.id, locationId: loc.id, invoice } },
  };
}

/** Run a confirmed action. Every branch goes through the same services the screens use. */
export async function execute(db: DbOrTx, ctx: Ctx, command: string, args: Record<string, unknown>): Promise<{ message: string; href?: string }> {
  // The same check as every screen: the role, and a company that is read-only does nothing.
  const need = (cap: string) => assertCan(ctx, cap);
  const s = (k: string) => String(args[k] ?? "");
  const n = (k: string) => Number(args[k] ?? 0);
  switch (command) {
    case "send_document": {
      need(s("kind") === "po" ? "purchasing.edit" : "sales.edit");
      const r = await sendDocument(db, ctx, s("kind") as DocKind, s("id"), { to: s("to") });
      const hrefs: Record<string, string> = { quote: "/quotes", order: "/orders", po: "/purchasing", invoice: "/invoices" };
      return { message: r.sent ? `Sent to ${r.to}.` : `Kept for ${r.to}; email is not set up yet (add RESEND_API_KEY).`, href: `${hrefs[s("kind")] ?? ""}/${s("id")}` };
    }
    case "buy_label": {
      need("inventory.edit");
      const label = await buyLabel(db, ctx, {
        shipmentId: s("shipmentId"),
        providerShipmentId: s("providerShipmentId") || null,
        rateId: s("rateId"),
        parcel: { weightLb: n("weightLb"), length: n("length"), width: n("width"), height: n("height") },
        notifyCustomer: true,
      });
      return { message: `Bought: ${label.carrier} ${label.service}, tracking ${label.trackingCode}. Print it from the shipment.`, href: `/shipments/${s("shipmentId")}` };
    }
    case "start_count": {
      need("inventory.edit");
      const kind = s("kind");
      const what: NewCount = kind === "location" ? { kind: "location", locationId: s("locationId") } : kind === "class" ? { kind: "class", abcClass: (s("abcClass") || "A") as "A" | "B" | "C" } : { kind: "due" };
      const sheet = await createCountSession(db, ctx, { ...what, blind: true });
      return { message: `${sheet.number} is open: count it on a tablet under /go, or print the sheet.`, href: `/inventory/counts/${sheet.id}` };
    }
    case "receive_po": {
      need("inventory.edit");
      const { purchaseOrderLines } = await import("@/lib/db/schema");
      const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, s("poId")));
      const open = lines.filter((l) => l.lineType === "item" && Number(l.qty) - Number(l.qtyReceived) - Number(l.qtyCancelled) > 0);
      const r = await receivePurchaseOrder(db, ctx, { poId: s("poId"), lines: open.map((l) => ({ poLineId: l.id, qty: Number(l.qty) - Number(l.qtyReceived) - Number(l.qtyCancelled), locationId: s("locationId") })) });
      return { message: `Received ${r.number}.`, href: `/purchasing/${s("poId")}` };
    }
    case "ship_order": {
      need("inventory.edit");
      const sh = await shipOrderInFull(db, ctx, s("orderId"), s("locationId"));
      if (args.invoice) {
        const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
        const inv = await createInvoiceFromShipment(db, ctx, { shipmentId: sh.id, taxRatePct: org?.settings.defaultTaxRatePct ?? 0 });
        return { message: `Shipped ${sh.number} and invoiced ${inv.number}.`, href: `/invoices/${inv.id}` };
      }
      return { message: `Shipped ${sh.number}.`, href: `/shipments/${sh.id}` };
    }
    case "invoice_shipment": {
      need("sales.edit");
      const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
      const inv = await createInvoiceFromShipment(db, ctx, { shipmentId: s("shipmentId"), taxRatePct: org?.settings.defaultTaxRatePct ?? 0 });
      return { message: `Invoiced ${inv.number}.`, href: `/invoices/${inv.id}` };
    }
    case "confirm_order":
      need("sales.edit");
      await confirmOrder(db, ctx, s("orderId"));
      return { message: "Order confirmed.", href: `/orders/${s("orderId")}` };
    case "release_wo":
      need("production.edit");
      await releaseWorkOrder(db, ctx, s("workOrderId"));
      return { message: "Work order released.", href: `/work-orders/${s("workOrderId")}` };
    case "log_time": {
      need("time.log");
      await logTime(db, ctx, { projectId: s("projectId"), employeeId: s("employeeId"), hours: n("hours"), notes: s("notes") || null });
      return { message: `${n("hours")} h logged.`, href: `/projects/${s("projectId")}` };
    }
    case "start_timer": {
      need("time.log");
      await startTimer(db, ctx, { projectId: s("projectId"), employeeId: s("employeeId") });
      return { message: "Timer started.", href: `/projects/${s("projectId")}` };
    }
    case "stop_timers": {
      need("time.log");
      const ids = Array.isArray(args.ids) ? (args.ids as string[]) : [];
      const mine = ids.length ? await db.select({ id: timeEntries.id }).from(timeEntries).where(and(eq(timeEntries.orgId, ctx.orgId), inArray(timeEntries.id, ids))) : [];
      for (const t of mine) await stopTimer(db, ctx, t.id);
      return { message: `${mine.length} timer${mine.length === 1 ? "" : "s"} stopped.`, href: "/time" };
    }
    case "invoice_project": {
      need("books.edit");
      const inv = await invoiceProject(db, ctx, { projectId: s("projectId"), amount: args.amount ? n("amount") : null });
      return { message: `${inv.number} issued.`, href: `/invoices/${inv.id}` };
    }
    case "delete_doc": {
      const kind = s("kind");
      if (kind === "project") {
        need("projects.edit");
        const p = await deleteProject(db, ctx, s("id"));
        return { message: `${p.number} deleted.`, href: "/projects" };
      }
      if (kind === "po") {
        need("purchasing.edit");
        const po = await deletePurchaseOrder(db, ctx, s("id"));
        return { message: `${po.number} deleted.`, href: "/purchasing" };
      }
      if (kind === "order") {
        need("sales.edit");
        const o = await deleteOrder(db, ctx, s("id"));
        return { message: `${o.number} deleted.`, href: "/orders" };
      }
      if (kind === "quote") {
        need("sales.edit");
        const q = await deleteQuote(db, ctx, s("id"));
        return { message: `${q.number} deleted.`, href: "/quotes" };
      }
      if (kind === "wo") {
        need("production.edit");
        const wo = await deleteWorkOrder(db, ctx, s("id"));
        return { message: `${wo.number} deleted.`, href: "/work-orders" };
      }
      throw new Error("Nothing to delete.");
    }
    case "close_po":
      need("purchasing.edit");
      await setPoStatus(db, ctx, s("poId"), "closed", { reason: s("reason") });
      return { message: "PO closed.", href: `/purchasing/${s("poId")}` };
    case "po_status":
      need("purchasing.edit");
      await setPoStatus(db, ctx, s("poId"), s("status") as "sent");
      return { message: `PO marked ${s("status")}.`, href: `/purchasing/${s("poId")}` };
    case "pay_bill": {
      need("books.edit");
      const p = await payBill(db, ctx, { billId: s("billId"), amount: n("amount"), paidAt: today() });
      return { message: `Payment ${p.number} recorded.`, href: `/bills/${s("billId")}` };
    }
    case "customer_payment": {
      need("books.edit");
      const p = await recordCustomerPayment(db, ctx, { invoiceId: s("invoiceId"), amount: n("amount"), paidAt: today() });
      return { message: `Payment ${p.number} recorded.`, href: `/invoices/${s("invoiceId")}` };
    }
    case "quote_status":
      need("sales.edit");
      await setQuoteStatus(db, ctx, s("quoteId"), s("status") as "sent" | "lost", s("reason") || undefined);
      return { message: `Quote marked ${s("status")}.`, href: `/quotes/${s("quoteId")}` };
    case "accept_quote": {
      need("sales.edit");
      const won = await winQuote(db, ctx, s("quoteId"));
      const jobs = won.jobs.length ? `, with ${won.jobs.length === 1 ? `work order ${won.jobs[0].number}` : `${won.jobs.length} work orders`}` : "";
      return { message: won.held ? `Order ${won.order.number} created and held: ${won.held}` : `Order ${won.order.number} confirmed${jobs}.`, href: `/orders/${won.order.id}` };
    }
    case "add_order_line": {
      need("sales.edit");
      await addOrderLine(db, ctx, s("orderId"), { itemId: s("itemId"), qty: n("qty") }, "added from assistant");
      return { message: "Line added.", href: `/orders/${s("orderId")}` };
    }
    case "clock_in": {
      need("shopfloor.clock");
      await clockIn(db, ctx, { operationId: s("operationId"), employeeId: s("employeeId") });
      return { message: "Clocked in.", href: "/shop-floor" };
    }
    case "create_wo": {
      need("production.edit");
      const wo = await createWorkOrder(db, ctx, { itemId: s("itemId"), qty: n("qty"), dueDate: args.dueDate ? s("dueDate") : null });
      return { message: `${wo.number} created.`, href: `/work-orders/${wo.id}` };
    }
    case "pos_from_shortages": {
      need("purchasing.edit");
      const ids = (args.itemIds as string[]) ?? [];
      const report = (await shortageReport(db, ctx.orgId)).filter((r) => ids.includes(r.itemId) && r.preferredVendorId);
      const byVendor = new Map<string, typeof report>();
      for (const r of report) byVendor.set(r.preferredVendorId!, [...(byVendor.get(r.preferredVendorId!) ?? []), r]);
      const made: { id: string; number: string }[] = [];
      for (const [vendorId, rows] of byVendor) {
        const po = await createPurchaseOrder(db, ctx, { vendorId, orderDate: today(), lines: rows.map((r) => ({ itemId: r.itemId, qty: r.buyQty, unitCost: r.lastCost })) });
        made.push({ id: po.id, number: po.number });
      }
      if (!made.length) return { message: "Nothing to order.", href: "/purchasing/shortages" };
      return { message: `Created ${made.map((m) => m.number).join(", ")}.`, href: made.length === 1 ? `/purchasing/${made[0].id}` : "/purchasing" };
    }
    case "add_note": {
      await db.insert(activities).values({ orgId: ctx.orgId, userId: ctx.userId, partyType: s("partyType") as "customer", partyId: s("partyId"), type: "note", summary: s("summary"), dueAt: args.dueAt ? new Date(`${s("dueAt")}T09:00:00`) : null, done: !args.dueAt });
      const href = s("partyType") === "customer" ? `/customers/${s("partyId")}` : s("partyType") === "vendor" ? `/vendors/${s("partyId")}` : `/crm/${s("partyId")}`;
      return { message: args.dueAt ? "Follow-up scheduled." : "Note logged.", href };
    }
    case "downtime": {
      need("maintenance.edit");
      await db.insert(downtimeLogs).values({ orgId: ctx.orgId, assetId: s("assetId"), reason: s("reason") });
      await db.update(assets).set({ status: "down", updatedAt: new Date() }).where(eq(assets.id, s("assetId")));
      return { message: "Downtime logged.", href: "/maintenance" };
    }
    default:
      throw new Error("Unknown command");
  }
}

/**
 * A number question in any words: read by the rules first; failing that, and
 * where the site has a model, rephrased by it into words the rules read. The
 * model only picks the measure, the breakdown and the period; the sums are
 * the same query either way.
 */
export async function askNumbers(text: string, asOf = today()) {
  const direct = parseSummary(text, asOf);
  if (direct) return direct;
  const rephrased = await llmInterpret(text, { pathname: "/summary" }, null);
  return rephrased ? parseSummary(rephrased, asOf) : null;
}

/** Optional: let a language model rephrase free text into one of the known commands. */
async function llmInterpret(text: string, page: PageContext, here: { kind: string; label: string } | null): Promise<string | null> {
  if (!aiConfigured()) return null;
  try {
    const res = await aiText({
      maxTokens: 120,
      system: `You translate a user's request inside a small-factory ERP into ONE command line the app understands, or NONE.
Known command shapes (examples):
- go to <screen>  (screens: purchase orders, orders, quotes, customers, vendors, items, inventory, work orders, schedule, shop floor, shipments, invoices, bills, ledger, reports, bank, quality, ncrs, gauges, people, maintenance, settings)
- <document number> e.g. SO-00057, PO-00012, WO-00050, INV-00087, Q-00003, SH-00087, BILL-00012
- receive PO-00012 | ship SO-00057 | invoice SH-00087 | confirm SO-00057 | release WO-00050 | close short PO-00012 reason | pay BILL-00012 | payment 500 on INV-00087 | mark Q-00003 sent | Q-00003 won | Q-00003 lost: reason | add 5 SKU to SO-00057
- receive this | ship this | confirm this | release this | delete this (when the user is on that document's page); delete PO-00012 | delete Q-00003 | delete WO-00050 (drafts only)
- clock in <employee> on WO-00050 op 20 | make 10 SKU due 2026-12-01 | create POs for shortages from <vendor>
- anything I should know (what is likely to go wrong: a late PO, a job over its hours, a slow payer, a part running out)
- <measure> by <breakdown> <period>, for any question about how much: measures sales, orders, purchases, payments, hours; breakdowns customer, product, vendor, rep, project, person, month, week; periods this week, last week, this month, last month, this quarter, last quarter, this year, last year, last 30 days, last 90 days, last 12 months, Q3 2026, November 2026 (e.g. "sales by customer this quarter", "purchases by vendor last year", "hours by person last month")
- heat <number> or lot <number> (where a heat or lot of material came from, its cert, the jobs it went into and the shipments it left on) | lots (the list of lots and certs)
- serial <number> (the job that made a unit, the BOM revision it was built to, and the shipment it left on) | clear to build (the jobs whose parts are all on the shelf today, and what the rest wait for) | waiting on customers (parts customers supply that open jobs are short of)
- when can we ship <qty> <SKU> (the first day it could leave, from the load on the schedule) | when will WO-00050 be done | when does SO-00057 ship | late jobs (jobs the schedule puts past their due date) | schedule | schedule for <work center> (what it runs next, with the days)
- late orders | what to buy | stock SKU | history SKU (what a part last sold for and how its last job ran against the estimate) | open POs from <vendor> | late deliveries | who owes us | bills due | cash | summary | gauges due | pm due | open ncrs | who is clocked in
- note on <customer>: text | follow up with <customer> tomorrow: text | downtime on <machine>: reason | find <name>
- log 2.5 hours on PRJ-00003 [for <employee>]: notes | start timer on PRJ-00003 | stop timer | invoice PRJ-00003 | unbilled | open projects | hours this week (service businesses)
- how do I <thing> (answers from help: receive a delivery, invoice a shipment, add a user, export everything)
Reply with the command line only, or NONE.`,
      content: `Page: ${page.pathname}${here ? ` (${here.kind} ${here.label})` : ""}\nRequest: ${text}`,
    });
    const out = res.text.trim();
    if (!out || out === "NONE" || out.length > 200) return null;
    return out;
  } catch {
    return null;
  }
}

export const ASSISTANT_PLACEHOLDER = 'Try "late orders", "stock SA-BRACKET-L", "receive PO-00012", "make 10 KIT-ROBOT-ARM"…';
