import type { BusinessType, ShopType } from "@/lib/modes";

/**
 * How each kind of shop uses Kitwise: the loop it runs, the screens it lives
 * in, what sign-up sets up for it, and where the product stops. Shared by the
 * public "Kitwise for …" pages, the sign-in page, Today and the walkthrough.
 */
export type Guide = {
  /** The kinds of business this guide is for (the company's businessType). */
  types: BusinessType[];
  /** /for/<slug> */
  slug: string;
  /** One or two words for a tab. */
  short: string;
  title: string;
  /** Who it is for, in a line. */
  who: string;
  examples: string[];
  pitch: string;
  /** The loop the shop runs, start to finish. */
  loop: { step: string; detail: string }[];
  /** The screens used most. */
  screens: { href: string; label: string; what: string }[];
  /** What sign-up sets up, or what stays out of the menu. */
  setUp: string;
  firstHour: string[];
  /** The sample company in the demo, when there is one for this kind of shop. */
  sample?: { type: BusinessType; name: string; kind: string; line: string; look: string[] };
  /** Where the product stops today. */
  notYet: string[];
};

/** The kinds of shop Kitwise is sold to. */
export const GUIDES: Guide[] = [
  {
    types: ["machining", "fabrication", "molding", "other"],
    slug: "job-shops",
    short: "Job shops",
    title: "Kitwise for job shops",
    who: "Machine shops, fabricators, sheet metal and molding shops of 5 to 50 people that make parts to their customers' drawings.",
    examples: ["CNC machine shops", "Sheet metal and fabrication", "Welding and structural steel", "Injection and rubber molding", "Turning and grinding"],
    pitch: "A quote knows what a part will cost because its routing knows the steps, the setup and the run time on each machine. The order becomes a job with a traveler, the hours clocked on the floor become its real cost, and each job shows what it made.",
    loop: [
      { step: "Quote", detail: "Cost from material, setup and run time on each work center, with the margin in view." },
      { step: "Order", detail: "Accept the quote against the customer's PO; the credit check runs on Confirm." },
      { step: "Job", detail: "A work order with its traveler; material that is short becomes a purchase order." },
      { step: "Run", detail: "Clock on and off each step on a tablet; record the first article and the final inspection." },
      { step: "Ship", detail: "Packing list and certificate of conformance; partial shipments allowed." },
      { step: "Bill", detail: "Invoice from the shipment; the job's estimate against what it really cost." },
    ],
    screens: [
      { href: "/quotes", label: "Quotes", what: "Price from the part's cost build-up, the setup spread over the quantity quoted." },
      { href: "/items", label: "Items & BOMs", what: "Parts, material, routings with setup and run times, and the cost roll-up." },
      { href: "/work-orders", label: "Work orders", what: "Material, steps, hours and the actual cost of each job." },
      { href: "/shop-floor", label: "Shop floor", what: "The tablet screen: clock on and off a step, or scan the traveler." },
      { href: "/schedule", label: "Schedule", what: "The hours of work waiting at each work center against its capacity." },
      { href: "/quality", label: "Quality", what: "Inspections, nonconformances, corrective actions and gauge calibration." },
    ],
    setUp: "Sign-up makes work centers for your kind of shop (saw, mills, lathes, deburr and inspection; or laser, shear, brake and welding; or presses and trim), each with a starting rate you change, plus first-article and final inspection plans.",
    firstHour: ["Check the work centers and the rates sign-up made.", "Import your customers and parts from a spreadsheet, or add one part with its material and routing.", "Quote it, accept it, and follow the job to an invoice."],
    notYet: [
      "A part you have never made is quoted line by line; an estimate built step by step from a drawing is not here yet.",
      "The schedule shows the hours waiting at each work center; it does not give each step a date or put jobs in order for you.",
      "One unit per part: bar stock bought by the foot and used by the inch is kept in one unit for now.",
      "Material certs are not carried from the receipt to the certificate of conformance yet.",
      "No EDI with large customers.",
    ],
  },
  {
    types: ["assembly", "manufacturer", "online"],
    slug: "contract-manufacturing",
    short: "Contract manufacturing",
    title: "Kitwise for contract manufacturers",
    who: "Kitting, assembly, cable and box builds, and electronics shops of 5 to 50 people that build what their customers design.",
    examples: ["Kitting and light assembly", "Cable and wire harness", "Box builds", "Electronics assembly", "Build to print for OEMs"],
    pitch: "A build is the customer's bill of materials and your steps. Kitwise checks what is on the shelf, buys what is short, tracks lots through the build, and prints the certificate of conformance that ships with it.",
    loop: [
      { step: "Quote", detail: "Cost from the BOM and routing, with price breaks by quantity." },
      { step: "Order", detail: "The customer's PO, read from the PDF or typed in." },
      { step: "Plan", detail: "One work order per build; shortages become one purchase order per vendor." },
      { step: "Build", detail: "Issue or backflush parts, clock labour on a tablet, inspect before it ships." },
      { step: "Ship", detail: "Packing list and certificate of conformance with the lots in it." },
      { step: "Bill", detail: "Invoice from the shipment; the margin by job and by customer." },
    ],
    screens: [
      { href: "/items", label: "Items & BOMs", what: "Parts, assemblies, bills of materials with revisions, routings and the cost roll-up." },
      { href: "/work-orders", label: "Work orders", what: "Material, steps, labour and actual cost for each build." },
      { href: "/purchasing/shortages", label: "What to buy", what: "Everything short for open builds, one purchase order per vendor." },
      { href: "/shop-floor", label: "Shop floor", what: "The tablet screen: clock on and off a step, or scan the traveler." },
      { href: "/quality", label: "Quality", what: "Inspections, nonconformances, corrective actions and gauge calibration." },
      { href: "/orders", label: "Sales orders", what: "Did we make money on each order: the quote against the actual cost." },
    ],
    setUp: "Sign-up makes kitting, assembly, wire, test, pack and inspection work centers, each with a starting rate you change, plus first-article and final inspection plans.",
    firstHour: ["Check the work centers and the rates sign-up made.", "Import your customers, parts and a bill of materials from a spreadsheet.", "Quote one build, accept it, and follow the work order to an invoice."],
    sample: {
      type: "manufacturer",
      name: "Northline Kitting & Assembly",
      kind: "a kitting and assembly shop",
      line: "A kitting shop with three programs and about 120 orders in every state.",
      look: ["A work order with material issued and labour clocked.", "The schedule by work center.", "Job margins on Reports."],
    },
    notYet: [
      "Parts the customer supplies are not kept apart from your own stock yet.",
      "Lots, not serial numbers.",
      "No list of which builds have every part on the shelf; each work order shows what it is short.",
      "No EDI with large customers.",
    ],
  },
];

/** Guides for the older trades, kept for their sample companies until they leave the demo. Not listed anywhere. */
const OLDER: Guide[] = [
  {
    types: ["wholesaler"],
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
    setUp: "Bills of materials, routings, work orders, the shop floor, quality and machines are switched off.",
    firstHour: ["Import products with cost, price and reorder point.", "Import customers and suppliers.", "Enter opening stock with a count, then take the first order."],
    sample: {
      type: "wholesaler",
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
    types: ["services"],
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
    setUp: "Stock, shipments, work orders, the shop floor and quality are switched off. Switch stock on if you carry parts.",
    firstHour: ["Add your people with a cost rate and a bill rate.", "Add the services you quote, each with a price.", "Create a project, log a day against it, and invoice it."],
    sample: {
      type: "services",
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
];

/** Kinds of shop, and which choice at sign-up fits them. */
export const FIND_YOURS: { business: string; guide: string; pick: ShopType; note: string }[] = [
  { business: "CNC machine shop, turning, grinding", guide: "job-shops", pick: "machining", note: "Saw, mills, lathes, deburr and inspection to start." },
  { business: "Sheet metal, fabrication, welding", guide: "job-shops", pick: "fabrication", note: "Laser, shear, press brake, welding and finishing." },
  { business: "Injection or rubber molding", guide: "job-shops", pick: "molding", note: "Presses, trim, assembly and inspection." },
  { business: "Kitting, cable and box builds, electronics", guide: "contract-manufacturing", pick: "assembly", note: "Kitting, assembly, wire, test and pack." },
  { business: "Another kind of shop", guide: "job-shops", pick: "other", note: "Two work centers to rename, and the rest added as you go." },
];

export function guideFor(type: BusinessType | string | undefined): Guide {
  return [...GUIDES, ...OLDER].find((g) => g.types.includes(type as BusinessType) || g.slug === type) ?? GUIDES[1];
}

/** Whether a guide is one of the public ones (/for/<slug>). */
export function isPublicGuide(g: Guide): boolean {
  return GUIDES.includes(g);
}

/** Who a guide is for, as a plural: "job shops", "contract manufacturers". */
export function audience(g: Guide): string {
  return g.title.replace(/^Kitwise for /, "");
}
