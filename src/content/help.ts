import { PATHS, pathFor, type PathId } from "./walkthrough";
import type { BusinessType, Modes } from "@/lib/modes";

/** One how-to: what someone types into Help or the assistant, and the answer. */
export type HelpEntry = {
  slug: string;
  title: string;
  section: string;
  /** The answer, one step per line. */
  steps: string[];
  /** Where to go to do it. */
  href?: string;
  /** Extra words people use for it. */
  keywords?: string[];
  /** Shown only to companies with one of these switched on; everyone when absent. */
  modes?: (keyof Modes)[];
  /** A walkthrough step, shown only to the kind of business that walkthrough is for. */
  path?: PathId;
};

const GOODS: (keyof Modes)[] = ["make", "stock", "retail", "sellOnline"];
const SHIPS: (keyof Modes)[] = ["make", "stock", "sellOnline"];

const HOWTO: HelpEntry[] = [
  // Sell
  { slug: "new-customer", title: "Add a customer", section: "Sell", href: "/customers/new", steps: ["Customers → New customer.", "Name, terms and billing address are enough to start; price lists, ship-to addresses, credit limit and contacts live on the customer's page."], keywords: ["client", "account"] },
  { slug: "quote", title: "Make a quote", section: "Sell", href: "/quotes/new", steps: ["Quotes → New quote, or press New quote on a lead.", "Pick the customer and add lines; a price list or quantity break fills the price, and the cost build-up shows the margin.", "Create, then Print / PDF, then Mark sent. Won it? Accept and create sales order."], keywords: ["estimate", "proposal", "rfq", "price"] },
  { slug: "order", title: "Create a sales order without a quote", section: "Sell", href: "/orders/new", steps: ["Sales orders → New.", "Customer, lines, promised date. Create order confirms it straight away; untick Confirm immediately to keep it as a draft. The credit check runs when it is confirmed.", "A make item gets a work order with Create work orders; a stock item ships from Ship in full."], keywords: ["so", "sales order", "on demand"], modes: SHIPS },
  { slug: "credit-hold", title: "Put a customer on credit hold or set a limit", section: "Sell", href: "/customers", steps: ["Open the customer, Edit, set Credit limit or tick Credit hold.", "Confirming an order over the limit or on hold stops with a message; an owner can override from the order page."], keywords: ["credit", "limit", "hold"] },
  { slug: "price-list", title: "Set customer prices and quantity breaks", section: "Sell", href: "/customers", steps: ["Open the customer → Price list, add the item, minimum quantity and price.", "Leave the customer blank on an item's price list for a general price.", "Quotes and orders pick the highest break at or below the quantity."], keywords: ["pricing", "discount", "break"] },
  { slug: "lead", title: "Log a lead and follow it up", section: "Sell", href: "/crm", steps: ["Leads → New lead: company, contact, estimated value, expected close.", "Set a next action with a date; it shows on Today until done.", "New quote on the lead links the quote; the lead moves to quoting, then won or lost."], keywords: ["crm", "prospect", "follow up", "pipeline"] },
  // Make
  { slug: "item-bom", title: "Add an item with a bill of materials and routing", section: "Make", href: "/items/new", steps: ["Items & BOMs → New item. Type make for things you build, buy for things you purchase.", "On the item: BOM lines (component, quantity, reference designator) and routing steps (work center, setup and run time).", "Roll up cost shows material, labor and overhead per unit."], keywords: ["part", "product", "sku", "bill of materials", "routing"], modes: ["make"] },
  { slug: "work-order", title: "Start and finish a work order", section: "Make", href: "/work-orders", steps: ["From a confirmed order press Create work orders, or Work orders → New for stock.", "Release to floor, then Issue all to pull components.", "Clock in and out on Shop floor, or Record labor on the work order.", "Complete work order with good and scrap quantities and the location the finished goods go into."], keywords: ["job", "wo", "production", "build", "complete"], modes: ["make"] },
  { slug: "shop-floor", title: "Clock in on the shop floor", section: "Make", href: "/shop-floor", steps: ["Shop floor is the tablet screen: pick the employee, find the job, press Clock in on its operation.", "Clock out with the good quantity and whether the operation is finished.", "The assistant does it too: clock in Grace Kim on WO-00050."], keywords: ["clock", "labor", "time", "tablet"], modes: ["make"] },
  { slug: "schedule", title: "See the schedule and load", section: "Make", href: "/schedule", steps: ["Schedule shows open operations per work center against capacity.", "Change priority and dates on the work order's page."], keywords: ["capacity", "load", "planning"], modes: ["make"] },
  // Buy and stock
  { slug: "po", title: "Raise a purchase order", section: "Buy and stock", href: "/purchasing/new", steps: ["Purchase orders → New PO, or What to buy → Create POs for everything short.", "Pick the vendor; costs and part numbers fill from the vendor's price list. Add a service line for freight or outside work.", "Create, then Mark sent and copy the email draft."], keywords: ["purchase", "buy", "vendor order"] },
  { slug: "receive", title: "Receive a delivery", section: "Buy and stock", href: "/purchasing", steps: ["Open the PO. In the Receive card set the quantity, lot and location per line, the packing slip, and press Receive.", "Over-receipt is allowed up to the tolerance in Settings. Close short cancels what will never arrive.", "Tick Record the vendor bill now to make the bill at the same time."], keywords: ["receiving", "delivery", "goods in", "packing slip"] },
  { slug: "bill-pay", title: "Enter and pay a vendor bill", section: "Buy and stock", href: "/bills", steps: ["From a received PO press Create bill, or Vendor bills → New for an expense bill.", "Open the bill, Pay with the amount and date. Void reverses it."], keywords: ["ap", "payable", "invoice from vendor", "pay"] },
  { slug: "stock", title: "Check and adjust stock", section: "Buy and stock", href: "/inventory", steps: ["Inventory shows on hand by item and location with lots.", "Adjust posts a counted quantity with a reason; the ledger posts the value change.", "Ask the assistant: stock of PCB-CTRL-A."], keywords: ["inventory", "on hand", "count", "adjust", "lot"], modes: GOODS },
  { slug: "shortages", title: "Know what to buy", section: "Buy and stock", href: "/purchasing/shortages", steps: ["What to buy lists everything below its reorder point or short for open work, with the preferred vendor.", "Create POs raises one PO per vendor."], keywords: ["reorder", "short", "mrp", "buy list"], modes: GOODS },
  // Ship and bill
  { slug: "ship", title: "Ship an order", section: "Ship and bill", href: "/orders", steps: ["On the order: Ship in full from a location, with carrier and tracking; or Pack a shipment for part of it.", "Print the packing list and the certificate of conformance from the shipment."], keywords: ["shipment", "pack", "delivery", "tracking"], modes: SHIPS },
  { slug: "invoice", title: "Invoice a shipment", section: "Ship and bill", href: "/invoices", steps: ["Tick Invoice it too when shipping, or open the shipment and press Invoice.", "Open the invoice to print it. Credit memo reverses part or all of it, with an optional restock."], keywords: ["bill the customer", "ar", "credit memo"], modes: SHIPS },
  { slug: "payment", title: "Record a customer payment", section: "Ship and bill", href: "/invoices/receive", steps: ["Invoices → Receive payment: customer, amount, reference, apply across open invoices.", "Anything left over stays as unapplied credit for the next invoice.", "Print or email a statement from the customer's page."], keywords: ["receive payment", "cash", "deposit", "statement"] },
  { slug: "email-document", title: "Email a quote, acknowledgement, purchase order, invoice or statement", section: "Ship and bill", href: "/invoices", steps: ["On the document's page, the Email card has the customer's or vendor's address and the subject filled in; change the wording if you like and press Send. The lines, the total and a link to view or print go with it.", "The card then shows what happened: sent, delivered, opened, bounced. A draft quote or purchase order becomes sent.", "Email goes out once RESEND_API_KEY is set (Settings shows whether it is); until then the message is kept on the document. The assistant does it too: email INV-00042."], keywords: ["send", "mail", "resend", "delivered", "opened", "bounced", "acknowledgement", "statement"] },
  { slug: "pay-link", title: "Let a customer pay an invoice by card", section: "Ship and bill", href: "/invoices", steps: ["With Stripe set up (STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET), an open invoice has Pay by card: press Add a pay link.", "The link prints on the invoice and goes in the email. When the customer pays, the payment records itself against the invoice and posts to the books; the link switches off once the invoice is paid.", "A payment recorded by hand or a void switches the link off too."], keywords: ["stripe", "card", "pay online", "payment link", "bank payment"] },
  // Books
  { slug: "ledger", title: "Read the ledger and reports", section: "Books", href: "/books", steps: ["Ledger lists every posting, each linked to the document that caused it.", "Reports: P&L, balance sheet, cash flow, AR and AP aging, margin by order, job and project margins, sales tax, 1099, close checklist."], keywords: ["gl", "journal", "p&l", "balance sheet", "accounting"] },
  { slug: "margin", title: "Did we make money on an order, job or project", section: "Books", href: "/books/reports", steps: ["Open the sales order, work order or project: Did we make money shows the price against the estimated cost (the quote's cost build-up or the standard cost) and the actual cost (what the work orders cost, the average cost at shipping, or the hours and expenses logged), the margin, and one line saying where the difference came from.", "Reports → Margin by order lists every shipped order in the period the same way.", "Ask the assistant: what did we make on SO-00057."], keywords: ["profit", "margin", "variance", "estimate vs actual", "job cost", "cost overrun"] },
  { slug: "saved-views", title: "Save a list's filters as a view, pin it to Today, have it emailed", section: "Admin", href: "/orders", steps: ["Filter any list (orders, quotes, invoices, purchase orders, work orders, customers, vendors, items, inventory, bills), then Save these filters as… under the filter bar.", "Open the view and Pin to Today: it shows there as a table with totals. Set it to be emailed daily or on Mondays, or press Email now.", "The Monday digest carries the pinned views too."], keywords: ["view", "filter", "pin", "dashboard", "schedule", "report by email"] },
  { slug: "trends", title: "The trends on Today", section: "Admin", href: "/", steps: ["Today shows eight weeks of on-time delivery, work in progress (or the age of unbilled work for a service firm), inventory accuracy (count adjustments against the value on the shelf) and quote win rate, each from what is already recorded.", "Open one to see the list behind it."], keywords: ["kpi", "on-time", "win rate", "inventory accuracy", "wip", "unbilled"] },
  { slug: "digest", title: "The Monday digest", section: "Admin", href: "/settings", steps: ["Settings → Email and the weekly digest: put an address in Monday digest to. Every Monday it gets what is late, cash and receivables, what shipped or was billed, what was quoted, the trends and the pinned views.", "Send this week's digest now sends it straight away, to check it.", "It runs on the server's morning schedule once CRON_SECRET and RESEND_API_KEY are set."], keywords: ["weekly email", "summary", "monday", "report"] },
  { slug: "bank", title: "Reconcile the bank", section: "Books", href: "/books/bank", steps: ["Ledger → Bank: upload the bank's CSV (date, description, amount are detected).", "Auto-match against the ledger, then post what is left straight into reconciled entries."], keywords: ["bank statement", "reconcile", "import csv"] },
  { slug: "recurring", title: "Post a recurring entry", section: "Books", href: "/books/recurring", steps: ["Ledger → Recurring: save a template with its lines and frequency.", "Post now posts it and moves the next date."], keywords: ["template", "accrual", "monthly"] },
  { slug: "budgets", title: "Set budgets", section: "Books", href: "/books/budgets", steps: ["Ledger → Budgets: a figure per account per month; the report shows actual against budget."], keywords: ["budget", "variance"] },
  // Quality, people, machines
  { slug: "inspection", title: "Record an inspection or an NCR", section: "Quality", href: "/quality", steps: ["Inspections: pick the plan, record measurements and pass or fail.", "NCRs & CAPAs: open an NCR with disposition, root cause, containment and cost; a CAPA carries the preventive action and its effectiveness check."], keywords: ["ncr", "capa", "nonconformance", "quality"], modes: ["make"] },
  { slug: "gauge", title: "Calibrate a gauge", section: "Quality", href: "/quality/gauges", steps: ["Gauges: each has an interval; Calibrate records the date, result and certificate; the due list shows on Today and to the assistant (gauges due)."], keywords: ["calibration", "gauge"], modes: ["make"] },
  { slug: "employee", title: "Add a person or a training record", section: "People", href: "/people", steps: ["People (Employees in a factory) → the form on the right: name, cost per hour, skills, department; a bill rate if you bill their time.", "Training records feed the skills matrix and the renewal list, so a licence or certificate about to expire shows up."], keywords: ["staff", "worker", "training", "skills"] },
  { slug: "machine", title: "Log machine downtime or maintenance", section: "Machines", href: "/maintenance", steps: ["Maintenance: machines with make, model and location; PM tasks with intervals; Downtime logs a stoppage with a reason.", "The assistant: downtime on CNC1: spindle fault."], keywords: ["downtime", "pm", "asset", "breakdown"], modes: ["make", "retail"] },
  // Any business: what is switched on
  { slug: "modes", title: "Switch parts of the system on or off", section: "Admin", href: "/settings#modes", steps: ["Settings → What you use: making things, keeping stock, projects and services, counter sales.", "Switching a part off hides its screens and keeps its data; switching it back on brings everything back.", "A repair shop might run projects and stock together; a bakery that also wholesales might run counter sales and sales orders."], keywords: ["business type", "modes", "menu", "hide", "module", "turn on", "turn off", "kind of business"] },
  // Stock and trading
  { slug: "product", title: "Add a product with its price and cost", section: "Buy and stock", href: "/items/new", modes: ["stock", "serve", "retail", "sellOnline"], steps: ["Products → New product: a short code, the name, the kind (bought in, made here, service), cost and price.", "Reorder point and reorder quantity drive What to buy.", "The list shows price, cost and margin side by side."], keywords: ["item", "sku", "price list", "catalog", "catalogue"] },
  { slug: "backorders", title: "See what is on backorder", section: "Sell", href: "/orders/backorders", modes: ["stock", "sellOnline"], steps: ["Sales orders → Backorders lists confirmed order lines the shelf cannot fill, earliest promise first.", "Each line shows what can ship now, what is short, and the purchase order coming to fill it; a late one is red.", "Ship what you have with Pack a shipment; the rest stays on the list until stock arrives."], keywords: ["back order", "short", "cannot ship", "out of stock", "waiting"] },
  // Projects and services
  { slug: "project", title: "Start a project", section: "Projects", href: "/projects/new", modes: ["serve"], steps: ["Projects → New project: name, customer, and how it bills: fixed price or time and materials.", "Or win a quote: on the quote, Accept and start a project. The quote total becomes the budget and each line becomes a task.", "Budget hours and budget amount are what the job is measured against."], keywords: ["job", "engagement", "contract", "fixed price", "time and materials", "t&m"] },
  { slug: "log-time", title: "Log time or run a timer", section: "Projects", href: "/time", modes: ["serve"], steps: ["Time & expenses → Log time: person, project, date, hours, what was done.", "Or Start a timer and stop it when the work ends; it rounds to six minutes.", "The assistant: log 3 hours on PRJ-00012, start timer on PRJ-00012, stop timer."], keywords: ["timesheet", "hours", "timer", "clock", "track time"] },
  { slug: "project-expense", title: "Add materials or an expense to a project", section: "Projects", href: "/projects", modes: ["serve"], steps: ["On the project, Expenses: description, amount, and whether the customer pays for it.", "On a time and materials project a billable expense is invoiced at cost plus the project's markup."], keywords: ["materials", "markup", "mileage", "permit", "subcontractor", "cost"] },
  { slug: "project-invoice", title: "Invoice a project", section: "Projects", href: "/projects", modes: ["serve"], steps: ["Time and materials: on the project, Invoice what is unbilled. One line per person and rate, plus billable expenses with markup.", "Fixed price: Bill progress with an amount and a description (deposit, 50% at rough-in, final).", "Voiding the invoice puts the hours and expenses back on the unbilled list."], keywords: ["bill", "progress billing", "deposit", "stage payment", "unbilled", "milestone"] },
  { slug: "project-margin", title: "See whether a job is making money", section: "Projects", href: "/projects", modes: ["serve"], steps: ["Projects lists hours, cost, billed, unbilled and margin for every job, and counts the ones over budget.", "On a project the top row shows hours against budget, cost so far and margin while the job is still running.", "Ask the assistant: over budget, or unbilled."], keywords: ["profit", "budget", "overrun", "margin", "job cost"] },
  { slug: "bill-rate", title: "Set what a person costs and bills at", section: "Projects", href: "/people", modes: ["serve"], steps: ["People → open the person: Cost / hour is what an hour costs you, Bill rate / hour is what the customer pays.", "A project can carry its own rate that overrides each person's.", "Time already logged keeps the rates of the day it was logged."], keywords: ["rate", "hourly", "charge out", "billable"] },
  // Counter sales
  { slug: "daily-sales", title: "Enter the day's sales", section: "Counter sales", href: "/sales/new", modes: ["retail"], steps: ["Daily sales → Enter a day: how many of each item sold, from the till's end-of-day report.", "Enter cash counted and the card total; anything that does not add up is recorded as over or short.", "Post the day: stock comes off the shelf by recipe, and sales, tax and cost go to the books."], keywords: ["till", "z report", "end of day", "takings", "close", "pos", "register", "cash up"] },
  { slug: "recipe", title: "Give a product a recipe", section: "Counter sales", href: "/items", modes: ["retail", "stock"], steps: ["Add the ingredients first as products of kind Bought in, costed in the unit recipes use (litres, kilograms, each).", "On the product you sell (kind Made here) add recipe lines: the ingredient and how much one uses.", "The Cost card shows what one costs to make and the margin at its price. Selling it in Daily sales uses up the recipe."], keywords: ["ingredients", "menu", "food cost", "portion", "bom"] },
  { slug: "void-day", title: "Correct a day entered wrongly", section: "Counter sales", href: "/sales", modes: ["retail"], steps: ["Open the day, Void this day with a reason.", "Stock goes back on the shelf and the entries are reversed; enter the day again."], keywords: ["mistake", "undo", "wrong", "void"] },
  { slug: "waste", title: "Write off waste or a miscount", section: "Counter sales", href: "/inventory", modes: ["retail", "stock"], steps: ["Inventory → the product → Adjust / count: enter what is really there and a reason.", "The difference posts at cost, so waste shows in the margin."], keywords: ["spoiled", "shrink", "write off", "stocktake", "count"] },
  // Admin
  { slug: "settings", title: "Change company settings and document text", section: "Admin", href: "/settings", steps: ["Settings: company legal name and address (printed on documents), standard terms for quotes, POs and invoices, invoice footer, over-receipt tolerance, numbering."], keywords: ["company", "terms", "footer", "legal name"] },
  { slug: "users", title: "Invite someone and set their role", section: "Admin", href: "/settings", steps: ["Settings → People with access: add with an email and a temporary password; pick owner, office, shop, accountant or read-only.", "Shop can clock, receive and complete; office sells and buys; accountant works the books; owner does everything."], keywords: ["invite", "role", "permission", "user", "add a user", "new user", "add someone", "team member", "login for"] },
  { slug: "import", title: "Import customers, vendors, items or stock from a spreadsheet", section: "Admin", href: "/import", steps: ["Import data: upload CSV or Excel. The kind and the columns are worked out from the headers; change any of them.", "The check shows what will be new, updated, skipped, what cannot load, and rows that look like records you already have. Nothing is written until you press Import.", "Re-importing the same file updates rather than duplicates."], keywords: ["csv", "excel", "migrate", "upload", "spreadsheet"] },
  { slug: "import-quickbooks", title: "Move from QuickBooks, Xero or Sage 100", section: "Admin", href: "/import", steps: ["Export from the old system: the customer list, vendor list and products or items. Import each on Import data; the exports are recognised and mapped for you.", "On the day you switch, export the open invoices (A/R aging detail), the unpaid bills (A/P aging detail) and the trial balance, and import those three in that order with the same 'Balances as of' date.", "Open invoices and bills come in with their open amount against Opening Balance Equity; the trial balance posts as one journal entry, with receivables and payables skipped because the documents carry them.", "Check Books → Reports → Balance sheet against the old system, then stop entering anything there."], keywords: ["quickbooks", "qbo", "xero", "sage", "migrate", "switch", "opening balances", "trial balance", "convert"] },
  { slug: "open-invoices", title: "Bring in open invoices and bills from the old system", section: "Admin", href: "/import", steps: ["Export the open invoices (A/R aging detail) or unpaid bills (A/P aging detail) as of the day you switch.", "Import data: the file is recognised as open invoices or open bills. Lines with the same number are added up; a customer or vendor not on file is created by name.", "Each becomes an issued invoice or approved bill with its open amount, so payments, statements and aging work from day one."], keywords: ["receivables", "payables", "aging", "unpaid", "balance forward", "ar", "ap"] },
  { slug: "opening-balances", title: "Post opening balances from a trial balance", section: "Books", href: "/import", steps: ["Export the trial balance as of the day you switch and import it on Import data.", "Each line is matched to an account here by number, then name; anything unmatched becomes a new account in the right part of the chart. Change any line's account before posting.", "It posts as one journal entry on the date you give, with any difference to Opening Balance Equity. Receivables and payables are skipped when the open invoices and bills are already in."], keywords: ["trial balance", "opening balance equity", "go live", "cutover", "conversion"] },
  { slug: "duplicates", title: "Avoid and merge duplicate customers, vendors and items", section: "Admin", href: "/customers", steps: ["Creating a customer, vendor or item that looks like one you have (the same email, phone or address, or nearly the same name or SKU) shows a warning with links; open the existing one or create anyway.", "To merge two that already exist, open the one to remove and use Merge into another at the bottom of the page: pick the one to keep, tick the box, merge. Every quote, order, invoice, price, contact and note moves over; the duplicate is removed and the audit log records it.", "The import check lists rows that look like records you already have before anything is written."], keywords: ["duplicate", "merge", "same customer twice", "clean up", "dedupe"] },
  { slug: "practice", title: "Practice workspace: a copy of the company to train on", section: "Admin", href: "/settings", steps: ["Settings → Practice workspace → Make a practice copy. It copies everything, customers to ledger, into a second company that everyone here can open from the switcher at the top.", "Nothing done in the practice copy touches the real company. A banner says which one you are in.", "Reset to a fresh copy throws the practice copy away and copies the company again; Remove deletes it."], keywords: ["sandbox", "training", "test", "try", "copy of my company", "reset"] },
  { slug: "setup", title: "The setup checklist on Today", section: "Admin", href: "/", steps: ["A new company sees a checklist on Today: company details, first customer, first product, load what you have, first quote, first order, invite a colleague.", "It ticks itself as the work is done and goes away when everything is done, or when the owner hides it."], keywords: ["getting started", "first hour", "checklist", "onboarding"] },
  { slug: "export", title: "Export everything", section: "Admin", href: "/settings", steps: ["Settings → Your data → Export everything (owners): a zip with a CSV and a JSON file per table and the people with access.", "Every list also has a CSV export of its own."], keywords: ["backup", "download", "data", "leave"] },
  { slug: "delete", title: "Delete a quote, order, project, work order or PO", section: "Admin", href: "/walkthrough", steps: ["At the bottom of the document's side column: Delete, two clicks. Only documents nothing has happened on can go; the rest are cancelled or closed so the paper trail stays.", "A day of counter sales is voided, not deleted.", "The assistant: delete this, then Confirm."], keywords: ["remove", "undo", "cancel"] },
  { slug: "assistant", title: "Use the assistant", section: "Admin", href: "/walkthrough", steps: ["Press Ctrl K (Cmd K on a Mac) or Ask at the bottom right.", "Type a question (what's late, who owes us, stock of a part), a document number, or an action (receive this, ship SO-00057, pay BILL-00012). Actions show a proposal and wait for Confirm.", "It works with no outside service; with a model key it understands freer phrasing."], keywords: ["ask", "ctrl k", "command", "ai"] },
];

const WALKTHROUGH: HelpEntry[] = PATHS.flatMap((p) =>
  p.steps.map((s, i) => ({
    slug: `walkthrough-${p.id}-${i + 1}`,
    title: `Walkthrough ${i + 1}: ${s.title}`,
    section: "Walkthrough",
    steps: [...s.doing, ...s.see.map((x) => `Then: ${x}`), ...(s.ask ? [`Assistant: ${s.ask}`] : [])],
    href: s.where.href,
    keywords: [s.where.label.toLowerCase()],
    path: p.id,
  })),
);

export const HELP: HelpEntry[] = [...HOWTO, ...WALKTHROUGH];

/** The entries that apply to one company: its switched-on parts and its own walkthrough. */
export function helpFor(modes: Modes, type: BusinessType): HelpEntry[] {
  const path = pathFor(type).id;
  return HELP.filter((e) => (!e.modes || e.modes.some((m) => modes[m])) && (!e.path || e.path === path));
}

const STOP = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "my", "i", "do", "how", "can", "with", "for", "is", "it", "this", "up", "me", "our", "we"]);

function words(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
}

/** Rank help entries for a free-text question; best first, empty when nothing fits. */
export function searchHelp(q: string, limit = 8, among: HelpEntry[] = HELP.filter((e) => !e.path || e.path === "make")): HelpEntry[] {
  const qs = words(q);
  if (!qs.length) return [];
  const phrase = qs.join(" ");
  const scored = among.map((e) => {
    const title = words(e.title);
    const body = words([...e.steps, ...(e.keywords ?? []), e.section].join(" "));
    let score = 0;
    // The whole question inside the title or a keyword beats word-by-word hits.
    if (title.join(" ").includes(phrase)) score += 6;
    if ((e.keywords ?? []).some((k) => words(k).join(" ") === phrase || words(k).join(" ").includes(phrase))) score += 6;
    for (const w of qs) {
      if (title.some((t) => t === w || t.startsWith(w) || w.startsWith(t))) score += 3;
      else if ((e.keywords ?? []).some((k) => k.includes(w))) score += 2;
      else if (body.some((t) => t === w || t.startsWith(w))) score += 1;
    }
    return { e, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.e);
}
