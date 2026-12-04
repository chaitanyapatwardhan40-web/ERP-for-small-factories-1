import { STEPS } from "./walkthrough";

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
};

const HOWTO: HelpEntry[] = [
  // Sell
  { slug: "new-customer", title: "Add a customer", section: "Sell", href: "/customers/new", steps: ["Customers → New customer.", "Name, terms and billing address are enough to start; price lists, ship-to addresses, credit limit and contacts live on the customer's page."], keywords: ["client", "account"] },
  { slug: "quote", title: "Make a quote", section: "Sell", href: "/quotes/new", steps: ["Quotes → New quote, or press New quote on a lead.", "Pick the customer and add lines; a price list or quantity break fills the price, and the cost build-up shows the margin.", "Create, then Print / PDF, then Mark sent. Won it? Accept and create sales order."], keywords: ["estimate", "proposal", "rfq", "price"] },
  { slug: "order", title: "Create a sales order without a quote", section: "Sell", href: "/orders/new", steps: ["Sales orders → New.", "Customer, lines, promised date. Create, then Confirm; the credit check runs on Confirm.", "A make item gets a work order with Create work orders; a stock item ships from Ship in full."], keywords: ["so", "sales order", "on demand"] },
  { slug: "credit-hold", title: "Put a customer on credit hold or set a limit", section: "Sell", href: "/customers", steps: ["Open the customer, Edit, set Credit limit or tick Credit hold.", "Confirming an order over the limit or on hold stops with a message; an owner can override from the order page."], keywords: ["credit", "limit", "hold"] },
  { slug: "price-list", title: "Set customer prices and quantity breaks", section: "Sell", href: "/customers", steps: ["Open the customer → Price list, add the item, minimum quantity and price.", "Leave the customer blank on an item's price list for a general price.", "Quotes and orders pick the highest break at or below the quantity."], keywords: ["pricing", "discount", "break"] },
  { slug: "lead", title: "Log a lead and follow it up", section: "Sell", href: "/crm", steps: ["Leads → New lead: company, contact, estimated value, expected close.", "Set a next action with a date; it shows on Today until done.", "New quote on the lead links the quote; the lead moves to quoting, then won or lost."], keywords: ["crm", "prospect", "follow up", "pipeline"] },
  // Make
  { slug: "item-bom", title: "Add an item with a bill of materials and routing", section: "Make", href: "/items/new", steps: ["Items & BOMs → New item. Type make for things you build, buy for things you purchase.", "On the item: BOM lines (component, quantity, reference designator) and routing steps (work center, setup and run time).", "Roll up cost shows material, labor and overhead per unit."], keywords: ["part", "product", "sku", "bill of materials", "routing"] },
  { slug: "work-order", title: "Start and finish a work order", section: "Make", href: "/work-orders", steps: ["From a confirmed order press Create work orders, or Work orders → New for stock.", "Release to floor, then Issue all to pull components.", "Clock in and out on Shop floor, or Record labor on the work order.", "Complete work order with good and scrap quantities and the location the finished goods go into."], keywords: ["job", "wo", "production", "build", "complete"] },
  { slug: "shop-floor", title: "Clock in on the shop floor", section: "Make", href: "/shop-floor", steps: ["Shop floor is the tablet screen: pick the employee, find the job, press Clock in on its operation.", "Clock out with the good quantity and whether the operation is finished.", "The assistant does it too: clock in Grace Kim on WO-00050."], keywords: ["clock", "labor", "time", "tablet"] },
  { slug: "schedule", title: "See the schedule and load", section: "Make", href: "/schedule", steps: ["Schedule shows open operations per work center against capacity.", "Change priority and dates on the work order's page."], keywords: ["capacity", "load", "planning"] },
  // Buy and stock
  { slug: "po", title: "Raise a purchase order", section: "Buy and stock", href: "/purchasing/new", steps: ["Purchase orders → New PO, or What to buy → Create POs for everything short.", "Pick the vendor; costs and part numbers fill from the vendor's price list. Add a service line for freight or outside work.", "Create, then Mark sent and copy the email draft."], keywords: ["purchase", "buy", "vendor order"] },
  { slug: "receive", title: "Receive a delivery", section: "Buy and stock", href: "/purchasing", steps: ["Open the PO. In the Receive card set the quantity, lot and location per line, the packing slip, and press Receive.", "Over-receipt is allowed up to the tolerance in Settings. Close short cancels what will never arrive.", "Tick Record the vendor bill now to make the bill at the same time."], keywords: ["receiving", "delivery", "goods in", "packing slip"] },
  { slug: "bill-pay", title: "Enter and pay a vendor bill", section: "Buy and stock", href: "/bills", steps: ["From a received PO press Create bill, or Vendor bills → New for an expense bill.", "Open the bill, Pay with the amount and date. Void reverses it."], keywords: ["ap", "payable", "invoice from vendor", "pay"] },
  { slug: "stock", title: "Check and adjust stock", section: "Buy and stock", href: "/inventory", steps: ["Inventory shows on hand by item and location with lots.", "Adjust posts a counted quantity with a reason; the ledger posts the value change.", "Ask the assistant: stock of PCB-CTRL-A."], keywords: ["inventory", "on hand", "count", "adjust", "lot"] },
  { slug: "shortages", title: "Know what to buy", section: "Buy and stock", href: "/purchasing/shortages", steps: ["What to buy lists everything below its reorder point or short for open work, with the preferred vendor.", "Create POs raises one PO per vendor."], keywords: ["reorder", "short", "mrp", "buy list"] },
  // Ship and bill
  { slug: "ship", title: "Ship an order", section: "Ship and bill", href: "/orders", steps: ["On the order: Ship in full from a location, with carrier and tracking; or Pack a shipment for part of it.", "Print the packing list and the certificate of conformance from the shipment."], keywords: ["shipment", "pack", "delivery", "tracking"] },
  { slug: "invoice", title: "Invoice a shipment", section: "Ship and bill", href: "/invoices", steps: ["Tick Invoice it too when shipping, or open the shipment and press Invoice.", "Open the invoice to print it. Credit memo reverses part or all of it, with an optional restock."], keywords: ["bill the customer", "ar", "credit memo"] },
  { slug: "payment", title: "Record a customer payment", section: "Ship and bill", href: "/invoices/receive", steps: ["Invoices → Receive payment: customer, amount, reference, apply across open invoices.", "Anything left over stays as unapplied credit for the next invoice.", "Print a statement from the customer's page."], keywords: ["receive payment", "cash", "deposit", "statement"] },
  // Books
  { slug: "ledger", title: "Read the ledger and reports", section: "Books", href: "/books", steps: ["Ledger lists every posting, each linked to the document that caused it.", "Reports: P&L, balance sheet, cash flow, AR and AP aging, sales tax, 1099, close checklist."], keywords: ["gl", "journal", "p&l", "balance sheet", "accounting"] },
  { slug: "bank", title: "Reconcile the bank", section: "Books", href: "/books/bank", steps: ["Ledger → Bank: upload the bank's CSV (date, description, amount are detected).", "Auto-match against the ledger, then post what is left straight into reconciled entries."], keywords: ["bank statement", "reconcile", "import csv"] },
  { slug: "recurring", title: "Post a recurring entry", section: "Books", href: "/books/recurring", steps: ["Ledger → Recurring: save a template with its lines and frequency.", "Post now posts it and moves the next date."], keywords: ["template", "accrual", "monthly"] },
  { slug: "budgets", title: "Set budgets", section: "Books", href: "/books/budgets", steps: ["Ledger → Budgets: a figure per account per month; the report shows actual against budget."], keywords: ["budget", "variance"] },
  // Quality, people, machines
  { slug: "inspection", title: "Record an inspection or an NCR", section: "Quality", href: "/quality", steps: ["Inspections: pick the plan, record measurements and pass or fail.", "NCRs & CAPAs: open an NCR with disposition, root cause, containment and cost; a CAPA carries the preventive action and its effectiveness check."], keywords: ["ncr", "capa", "nonconformance", "quality"] },
  { slug: "gauge", title: "Calibrate a gauge", section: "Quality", href: "/quality/gauges", steps: ["Gauges: each has an interval; Calibrate records the date, result and certificate; the due list shows on Today and to the assistant (gauges due)."], keywords: ["calibration", "gauge"] },
  { slug: "employee", title: "Add an employee or a training record", section: "People", href: "/people", steps: ["Employees → New: name, badge, rate, skills, department, shift.", "Trainings on the employee feed the skills matrix and the renewal list."], keywords: ["staff", "worker", "training", "skills"] },
  { slug: "machine", title: "Log machine downtime or maintenance", section: "Machines", href: "/maintenance", steps: ["Maintenance: machines with make, model and location; PM tasks with intervals; Downtime logs a stoppage with a reason.", "The assistant: downtime on CNC1: spindle fault."], keywords: ["downtime", "pm", "asset", "breakdown"] },
  // Admin
  { slug: "settings", title: "Change company settings and document text", section: "Admin", href: "/settings", steps: ["Settings: company legal name and address (printed on documents), standard terms for quotes, POs and invoices, invoice footer, over-receipt tolerance, numbering."], keywords: ["company", "terms", "footer", "legal name"] },
  { slug: "users", title: "Invite someone and set their role", section: "Admin", href: "/settings", steps: ["Settings → People with access: add with an email and a temporary password; pick owner, office, shop, accountant or read-only.", "Shop can clock, receive and complete; office sells and buys; accountant works the books; owner does everything."], keywords: ["invite", "role", "permission", "user", "add a user", "new user", "add someone", "team member", "login for"] },
  { slug: "import", title: "Import customers, vendors, items or stock from a spreadsheet", section: "Admin", href: "/import", steps: ["Import data: pick the kind, upload CSV or Excel, map the columns, preview, import. Re-importing the same file updates rather than duplicates."], keywords: ["csv", "excel", "migrate", "upload"] },
  { slug: "export", title: "Export everything", section: "Admin", href: "/settings", steps: ["Settings → Your data → Export everything (owners): a zip with a CSV and a JSON file per table and the people with access.", "Every list also has a CSV export of its own."], keywords: ["backup", "download", "data", "leave"] },
  { slug: "delete", title: "Delete a quote, order, work order or PO", section: "Admin", href: "/walkthrough", steps: ["At the bottom of the document's side column: Delete, two clicks. Only documents nothing has happened on can go; the rest are cancelled or closed so the paper trail stays.", "The assistant: delete this, then Confirm."], keywords: ["remove", "undo", "cancel"] },
  { slug: "assistant", title: "Use the assistant", section: "Admin", href: "/walkthrough", steps: ["Press Ctrl K (Cmd K on a Mac) or Ask at the bottom right.", "Type a question (what's late, who owes us, stock of a part), a document number, or an action (receive this, ship SO-00057, pay BILL-00012). Actions show a proposal and wait for Confirm.", "It works with no outside service; with a model key it understands freer phrasing."], keywords: ["ask", "ctrl k", "command", "ai"] },
];

const WALKTHROUGH: HelpEntry[] = STEPS.map((s, i) => ({
  slug: `walkthrough-${i + 1}`,
  title: `Walkthrough ${i + 1}: ${s.title}`,
  section: "Walkthrough",
  steps: [...s.doing, ...s.see.map((x) => `Then: ${x}`), ...(s.ask ? [`Assistant: ${s.ask}`] : [])],
  href: s.where.href,
  keywords: [s.where.label.toLowerCase()],
}));

export const HELP: HelpEntry[] = [...HOWTO, ...WALKTHROUGH];

const STOP = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "my", "i", "do", "how", "can", "with", "for", "is", "it", "this", "up", "me", "our", "we"]);

function words(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
}

/** Rank help entries for a free-text question; best first, empty when nothing fits. */
export function searchHelp(q: string, limit = 8): HelpEntry[] {
  const qs = words(q);
  if (!qs.length) return [];
  const phrase = qs.join(" ");
  const scored = HELP.map((e) => {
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
