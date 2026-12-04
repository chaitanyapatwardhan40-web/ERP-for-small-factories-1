import type { BusinessType } from "@/lib/modes";

/**
 * How each kind of business uses Kitwise: the loop it runs, the screens it
 * lives in, what is switched off, and where the product stops. Shared by the
 * public "Kitwise for …" pages, the sign-in page and the walkthrough.
 */
export type Guide = {
  type: BusinessType;
  /** /for/<slug> */
  slug: string;
  /** One or two words for a tab. */
  short: string;
  title: string;
  /** Who it is for, in a line. */
  who: string;
  examples: string[];
  pitch: string;
  /** The loop the business runs, start to finish. */
  loop: { step: string; detail: string }[];
  /** The screens used most. */
  screens: { href: string; label: string; what: string }[];
  /** What is hidden for this kind of business. */
  hidden: string;
  firstHour: string[];
  /** The sample company in the demo. */
  sample: { name: string; kind: string; line: string; look: string[] };
  /** Where the product stops today. */
  notYet: string[];
};

export const GUIDES: Guide[] = [
  {
    type: "manufacturer",
    slug: "manufacturing",
    short: "Manufacturing",
    title: "Kitwise for shops that make or assemble things",
    who: "Job shops, kitting and assembly, fabrication, small food and goods producers.",
    examples: ["Machine and fabrication shops", "Kitting and light assembly", "Electronics and cable assembly", "Furniture and woodwork", "Small-batch food and cosmetics"],
    pitch: "A quote knows its cost because the item knows its parts and its steps. An accepted quote becomes an order, the order becomes work orders, and the hours and material that go into the job become its real cost.",
    loop: [
      { step: "Quote", detail: "Price from the bill of materials and routing, with the margin in view." },
      { step: "Order", detail: "Accept the quote; the credit check runs on Confirm." },
      { step: "Plan", detail: "One work order per make item; shortages become purchase orders." },
      { step: "Make", detail: "Issue material, clock labor on a tablet, complete good and scrap." },
      { step: "Ship", detail: "Packing list and certificate of conformance; partial shipments allowed." },
      { step: "Bill", detail: "Invoice from the shipment; cost of goods posts at actual cost." },
    ],
    screens: [
      { href: "/items", label: "Items & BOMs", what: "Parts, assemblies, bills of materials, routings and the cost roll-up." },
      { href: "/work-orders", label: "Work orders", what: "Material, operations, labor and actual cost for each job." },
      { href: "/shop-floor", label: "Shop floor", what: "The tablet screen: clock in and out against an operation." },
      { href: "/schedule", label: "Schedule", what: "Open operations by work center against capacity." },
      { href: "/purchasing/shortages", label: "What to buy", what: "Everything short for open work, one purchase order per vendor." },
      { href: "/quality", label: "Quality", what: "Inspections, nonconformances, corrective actions and gauge calibration." },
    ],
    hidden: "Projects, timesheets and daily counter sales stay out of the menu unless you switch them on.",
    firstHour: ["Import your items and customers from a spreadsheet.", "Enter one bill of materials and its routing, then roll up the cost.", "Quote it, accept it, and follow the work order to an invoice."],
    sample: {
      name: "Northline Kitting & Assembly",
      kind: "a kitting and assembly shop",
      line: "A kitting shop with three programs and about 120 orders in every state.",
      look: ["A work order with material issued and labor clocked.", "The schedule by work center.", "Job margins on Reports."],
    },
    notYet: ["The schedule shows load; it does not sequence jobs for you.", "Barcode scanning on the floor is planned, not here yet.", "No EDI with large customers."],
  },
  {
    type: "wholesaler",
    slug: "trading",
    short: "Trading",
    title: "Kitwise for businesses that buy and resell",
    who: "Trading companies, wholesalers, distributors, importers and parts suppliers.",
    examples: ["Restaurant and catering supply", "Industrial and electrical parts", "Building materials", "Packaging distributors", "Importers with a warehouse"],
    pitch: "Everything turns on one question: can we fill this order, and if not, when. Orders, the shelf and purchase orders are one set of numbers, so the answer is on the screen instead of in someone's head.",
    loop: [
      { step: "Price", detail: "Price lists and quantity breaks per customer fill the quote for you." },
      { step: "Order", detail: "Credit limit and credit hold are checked when you confirm." },
      { step: "Fill", detail: "Backorders shows what the shelf cannot cover and what is already coming." },
      { step: "Buy", detail: "What to buy raises one purchase order per supplier for everything short." },
      { step: "Receive", detail: "By line, with lot and location; the supplier's bill follows from it." },
      { step: "Ship and bill", detail: "Ship what you have, invoice it, keep the rest open; then collect." },
    ],
    screens: [
      { href: "/orders/backorders", label: "Backorders", what: "Confirmed lines short of stock, in promise order, with the purchase order that will fill each." },
      { href: "/purchasing/shortages", label: "What to buy", what: "Below the reorder point or short for open orders, with the preferred supplier and cost." },
      { href: "/items", label: "Products", what: "Price, cost, margin, what is on hand and where it reorders." },
      { href: "/inventory", label: "Inventory", what: "On hand by location and lot; counts and adjustments." },
      { href: "/customers", label: "Customers", what: "Terms, credit limit, price list, ship-to addresses, statements." },
      { href: "/books/reports", label: "Reports", what: "Margin by customer, receivables and payables aging, cash flow." },
    ],
    hidden: "Bills of materials, routings, work orders, the shop floor, quality and machines are switched off.",
    firstHour: ["Import products with cost, price and reorder point.", "Import customers and suppliers.", "Enter opening stock with a count, then take the first order."],
    sample: {
      name: "Tidewater Restaurant Supply",
      kind: "a restaurant supply wholesaler",
      line: "A restaurant supply house: 30 products, 12 customers, about 110 orders.",
      look: ["A hotel order shipped in part, waiting on glassware.", "A late purchase order holding up a caterer.", "A customer on credit hold with an order waiting."],
    },
    notYet: [
      "One unit per product: buying by the case and selling by the each needs two products for now.",
      "No drop-ship purchase order straight from an order line.",
      "Freight is a line on the purchase order; it is not spread over the goods as landed cost.",
      "No barcode scanning yet.",
    ],
  },
  {
    type: "services",
    slug: "services",
    short: "Services",
    title: "Kitwise for businesses that sell their time",
    who: "Contractors, installers, repair, agencies, studios and consultancies.",
    examples: ["Electricians, plumbers, HVAC", "Installers and fit-out", "Repair and maintenance", "Design and marketing agencies", "Engineering and IT consultancies"],
    pitch: "A job is a project: the quote sets its budget, people log hours and materials against it, and the invoice is built from what was logged or from the stages you agreed. You see the margin while the job is still running.",
    loop: [
      { step: "Quote", detail: "Service lines or a lump sum, with your terms on the printed quote." },
      { step: "Start", detail: "Accept the quote and it becomes a project with a budget and tasks." },
      { step: "Log", detail: "Hours by person and day, a running timer, materials and other costs." },
      { step: "Watch", detail: "Hours against budget, cost so far, margin, and what is not billed yet." },
      { step: "Bill", detail: "Time and materials in one click, or a deposit and stage payments on a fixed price." },
      { step: "Collect", detail: "Payments, statements and receivables aging, like any other invoice." },
    ],
    screens: [
      { href: "/projects", label: "Projects", what: "Every job with its hours, cost, billed, unbilled and margin." },
      { href: "/time", label: "Time & expenses", what: "The week's timesheet, a timer, and everything ready to invoice." },
      { href: "/quotes", label: "Quotes", what: "Quote, print, send, and turn the winner into a project." },
      { href: "/invoices", label: "Invoices", what: "Project invoices alongside any others, with payments and credit memos." },
      { href: "/people", label: "People", what: "Cost rate and bill rate per person; licences and training with expiry dates." },
      { href: "/books/reports", label: "Reports", what: "Profit and loss, receivables aging, cash flow, sales tax." },
    ],
    hidden: "Stock, shipments, work orders, the shop floor and quality are switched off. Switch stock on if you carry parts.",
    firstHour: ["Add your people with a cost rate and a bill rate.", "Add the services you quote, each with a price.", "Create a project, log a day against it, and invoice it."],
    sample: {
      name: "Brightline Electric",
      kind: "an electrical contractor",
      line: "An electrical contractor: seven people, 15 projects, eleven weeks of timesheets.",
      look: ["A fixed-price job about 20 hours over its 44-hour budget.", "A fit-out with two weeks of work not yet invoiced.", "A final invoice overdue while the customer waits on a rebate."],
    },
    notYet: [
      "No recurring invoices or retainers yet; a standing project billed monthly covers it by hand.",
      "No dispatch board or calendar of who is where.",
      "Time and materials do not post to the ledger until they are invoiced, so work in progress is not on the balance sheet.",
      "Payroll is not included; post it as a journal or import it.",
    ],
  },
  {
    type: "cafe",
    slug: "cafe",
    short: "Café or shop",
    title: "Kitwise for businesses that sell over the counter",
    who: "Cafés, bakeries, small restaurants, food trucks and shops.",
    examples: ["Coffee shops", "Bakeries and delis", "Small restaurants and food trucks", "Corner and gift shops", "Market stalls"],
    pitch: "Your till rings up the sales. Kitwise takes its end-of-day numbers and does the rest: each item sold takes its recipe off the shelf, the day's margin is worked out, the till is checked against the count, and the supplier order writes itself.",
    loop: [
      { step: "Menu", detail: "Each product has a price and, if you make it, a recipe of what one uses." },
      { step: "Order in", detail: "What to buy lists everything at or under its reorder point, one order per supplier." },
      { step: "Receive", detail: "Tick off the morning delivery; the supplier's bill follows from it." },
      { step: "Close", detail: "Enter how many of each sold and what the till took. One entry a day." },
      { step: "Read", detail: "Sales, stock used, margin and till over or short, by day and by item." },
      { step: "Pay", detail: "Supplier bills, rent and wages; sales tax collected is ready to report." },
    ],
    screens: [
      { href: "/sales", label: "Daily sales", what: "One entry per day: what sold, what it used, the margin and the till check." },
      { href: "/items", label: "Menu & stock", what: "Price, recipe cost and margin for everything you sell; what is on the shelf." },
      { href: "/purchasing/shortages", label: "What to buy", what: "Ingredients and supplies running low, with the usual supplier." },
      { href: "/purchasing", label: "Purchase orders", what: "Supplier orders, deliveries received, bills." },
      { href: "/inventory", label: "Inventory", what: "Count the shelf, write off waste." },
      { href: "/maintenance", label: "Maintenance", what: "The espresso machine, the oven, the fridge: cleaning and service on a schedule." },
    ],
    hidden: "Work orders, the shop floor, quality, projects and shipments are switched off. Catering on account uses a sales order and an invoice.",
    firstHour: ["Add ingredients and supplies with what they cost.", "Add what you sell with its price, and a recipe for anything you make.", "Count the shelf once, then enter tonight's sales."],
    sample: {
      name: "Second Street Coffee",
      kind: "a coffee shop",
      line: "A coffee shop: 16 drinks with recipes, pastries bought in, 35 days of sales.",
      look: ["A latte's recipe and what it costs to make.", "A day where the till came up short.", "Tomorrow's milk order, already raised."],
    },
    notYet: [
      "It is not a till: it does not take payments or print receipts. It works from your till's end-of-day report.",
      "One unit per product, so cost milk by the litre if recipes use litres.",
      "No options and extras on a product (an extra shot is its own product).",
      "No staff rota and no tip handling.",
    ],
  },
];

/** Other kinds of business, and which of the four set-ups fits them. */
export const FIND_YOURS: { business: string; setUpAs: BusinessType; note: string }[] = [
  { business: "Machine shop, fabricator, assembler", setUpAs: "manufacturer", note: "Bills of materials, routings, work orders." },
  { business: "Food, drink or cosmetics producer", setUpAs: "manufacturer", note: "Recipes as bills of materials, lots and shelf life on stock." },
  { business: "Maker selling online", setUpAs: "manufacturer", note: "Enter web orders by hand for now; store order intake is planned." },
  { business: "Wholesaler, distributor, importer", setUpAs: "wholesaler", note: "Price lists, backorders, purchasing." },
  { business: "Parts counter, trade supplier", setUpAs: "wholesaler", note: "Switch on counter sales too if most sales are walk-in." },
  { business: "Electrician, plumber, HVAC, installer", setUpAs: "services", note: "Fixed price with stage payments, or time and materials." },
  { business: "Agency, studio, consultancy", setUpAs: "services", note: "Hours by person at their bill rate; fixed fees as progress invoices." },
  { business: "Repair shop, garage", setUpAs: "services", note: "A project per job; switch on stock for the parts you carry." },
  { business: "Cleaning, landscaping, maintenance contracts", setUpAs: "services", note: "A standing project per customer, billed monthly." },
  { business: "Coffee shop, bakery, deli", setUpAs: "cafe", note: "Recipes use up ingredients as items sell." },
  { business: "Restaurant, food truck", setUpAs: "cafe", note: "Works from the till's item report; no table service or kitchen tickets." },
  { business: "Gift shop, corner shop, boutique", setUpAs: "cafe", note: "No recipes needed: each product sold comes straight off the shelf." },
];

export function guideFor(type: BusinessType | string | undefined): Guide {
  return GUIDES.find((g) => g.type === type || g.slug === type) ?? GUIDES[0];
}

/** Types that share another type's guide. */
export function guideTypeFor(type: BusinessType): BusinessType {
  return type === "online" || type === "other" ? "manufacturer" : type;
}
