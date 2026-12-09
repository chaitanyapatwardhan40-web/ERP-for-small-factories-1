/**
 * The walkthroughs: one full cycle per kind of business, each on its own
 * sample company. Shared by the Walkthrough screen, Help and the assistant.
 */
import type { BusinessType } from "@/lib/modes";

export type Step = {
  title: string;
  where: { href: string; label: string };
  doing: string[];
  see: string[];
  ask?: string;
  /** The same step on a phone or tablet under /go, where it has one. */
  phone?: string[];
};

/**
 * One job, start to finish, on the sample company. Written so someone can
 * read it aloud while clicking: where to go, what to type, what changed.
 */
export const STEPS: Step[] = [
  {
    title: "A lead comes in",
    where: { href: "/crm", label: "Leads" },
    doing: [
      "New lead: Helix Medical Devices, “30 sensor kits for Plant 2”, expected close in two weeks.",
      "Log a follow-up with a date; it shows on Today until it is done.",
      "Press New quote on the lead. Helix is already a customer, so it goes straight to a quote.",
    ],
    see: ["The lead moves to quoting and keeps a link to the quote."],
    ask: "follow up with Helix tomorrow: send the sensor kit quote",
  },
  {
    title: "Quote it",
    where: { href: "/quotes/new", label: "New quote" },
    doing: [
      "Customer Helix Medical Devices. Add KIT-SENSOR-SET, quantity 30.",
      "Leave the price blank: Helix has a price list, and 30 lands on the 25+ break at $340.",
      "Valid for 30 days, terms as you like. Create quote.",
      "Open Print / PDF to see what the customer gets, then Mark sent.",
    ],
    see: [
      "Estimated cost and gross margin on the right come from the kit’s BOM and routing, so you quote with the margin in view.",
      "Editing a sent quote bumps its revision; the customer-facing print shows it.",
    ],
    ask: "mark Q-00003 sent",
  },
  {
    title: "Win it",
    where: { href: "/quotes", label: "Quotes" },
    doing: [
      "On the quote: Won it? Type the customer’s PO number and press Accept and create sales order.",
      "On the new sales order press Confirm.",
    ],
    see: [
      "The quote is accepted and linked to the order; the lead is won.",
      "Confirm runs the credit check against Helix’s $75,000 limit (owners can override a hold).",
      "The order is confirmed and sits in the backlog on Today.",
    ],
    ask: "confirm this (on the order)",
  },
  {
    title: "Plan the work",
    where: { href: "/orders", label: "Sales orders" },
    doing: [
      "On the order press Create 1 work order. The kit is a make item, so it gets a work order for the open quantity, due on the promised date.",
      "Open the work order: materials come from the BOM, operations from the routing (pick, kit and label, final check).",
      "Materials short of stock are amber, with a link to What to buy.",
    ],
    see: ["The order is now in production, and its Work orders card tracks completion and operations as the job moves."],
  },
  {
    title: "Buy what is short",
    where: { href: "/purchasing/shortages", label: "What to buy" },
    doing: [
      "Press Create POs: one purchase order per vendor, costs from each vendor’s price list.",
      "On a PO: Mark sent, copy the email draft, then Receive when the goods arrive (per-line location, lot number, packing slip).",
      "Bill the received goods: on Vendor bills drop the vendor's bill to have it read and matched to the PO (Try a sample bill makes one from yesterday's delivery), or press Create bill on the PO. Then pay the bill.",
    ],
    see: [
      "Receiving posts Inventory and Accrued purchases; the bill moves it to Payables; paying posts Cash.",
      "Over-receipt is allowed up to the tolerance in Settings; a short delivery can be closed short.",
    ],
    ask: "receive this (on the PO), then pay BILL-00012",
    phone: [
      "Open /go on a phone and sign in as Jess Taylor, PIN 3333. Receive lists what is due in.",
      "Or scan the QR code on the PO printout. Every line is set to what is due: tap Received.",
    ],
  },
  {
    title: "Build it",
    where: { href: "/shop-floor", label: "Shop floor" },
    doing: [
      "On the work order press Release to floor, then Issue all to pull the components from stock.",
      "On Shop floor, clock an employee in on the first operation; clock out with the good quantity. Or record labor on the work order itself.",
      "When the last operation is done, press Complete work order: good quantity, scrap and reason, and the location the kits go into.",
    ],
    see: [
      "Issuing moves component cost into WIP; labor adds hours at the employee’s rate plus overhead.",
      "Completion puts 30 kits into stock at actual cost and clears WIP. The work order shows the actual unit cost.",
      "The Schedule shows load by work center while this is open.",
    ],
    ask: "clock in Grace Kim on WO-00050",
    phone: [
      "Print the traveler: the job and each step carry a QR code. On /go sign in as Grace Kim, PIN 2222, and scan a step.",
      "Tap Start, then Done with the good quantity. The pick list print says where each part is on the shelf.",
      "Robot arm and frame mount kits use their screws and labels at the Kit & label or Fit panels step: those parts come off the shelf when the step is reported, nobody issues them.",
    ],
  },
  {
    title: "Ship it",
    where: { href: "/orders", label: "Sales orders" },
    doing: [
      "On the order: Pack a shipment from MAIN. On the shipment, Shipping label: weigh the box, Get prices, pick UPS, FedEx or USPS and Buy label, then Print label.",
      "Press Ship now. Or Ship in full from the order with carrier and tracking typed in, with Invoice it too ticked.",
      "Print the packing list and the certificate of conformance from the shipment.",
    ],
    see: [
      "Stock drops by 30; the order moves to shipped; cost of goods is posted at the actual cost of the kits.",
      "The label's tracking number goes on the shipment and to Helix by email when it ships; its cost posts to Shipping and Postage. The sample company's labels are marked SAMPLE.",
    ],
    ask: "buy a label (on the shipment)",
  },
  {
    title: "Invoice it",
    where: { href: "/invoices", label: "Invoices" },
    doing: [
      "If you did not invoice with the shipment, open the shipment and press Invoice.",
      "Open the invoice and print it. Discounts, freight and the customer’s terms are on it.",
    ],
    see: [
      "Receivables and revenue are posted; the invoice is due on Helix’s net-45 terms.",
      "A credit memo on the invoice reverses part or all of it, with an optional restock.",
    ],
    ask: "invoice this (on the shipment)",
  },
  {
    title: "Get paid",
    where: { href: "/invoices", label: "Invoices" },
    doing: [
      "Open the invoice. Record a payment has the open amount filled in: pick the method, add the reference, record it.",
      "One check for several invoices goes through Receive payment instead, applied oldest first; anything left stays as unapplied credit.",
    ],
    see: ["Cash is posted, the invoice is paid, and AR aging on Reports goes down."],
    ask: "payment on INV-00087",
  },
  {
    title: "Count a shelf",
    where: { href: "/inventory/counts", label: "Cycle counts" },
    doing: [
      "Cycle counts lists the sheets: eight weeks of weekly counts, one counted yesterday waiting for review, and today's sheet of what is due.",
      "Open the one in review. The lines that are off are ticked: send them back to count again, or press Post.",
    ],
    see: [
      "Posting turns each difference into an adjustment at average cost. Lines that match post nothing but still count towards accuracy.",
      "Accuracy by place shows here and trends on Today. Books, WIP and unbilled shows what sits in each open job.",
    ],
    ask: "count accuracy",
    phone: ["On /go tap Count and open today's sheet. One line at a time: type what is on the shelf and press Save count.", "The sheet is blind, so the book never shows. Found something not on the sheet? Add it at the bottom."],
  },
  {
    title: "Look at the books",
    where: { href: "/books", label: "Ledger" },
    doing: [
      "Open the Ledger: every step above posted its own entry, each linked to the document that caused it.",
      "Reports: P&L, balance sheet, cash flow, AR and AP aging, sales tax, and the month-end close checklist.",
    ],
    see: ["Nobody did bookkeeping; the shop-floor events did it."],
    ask: "how are we doing",
  },
  {
    title: "Send the month to the accountant",
    where: { href: "/books/accountant", label: "For your accountant" },
    doing: [
      "Pick last month and their software, QuickBooks Online or Xero, and press Download CSV: one journal for the month, ready for their import.",
      "Name our accounts as theirs below once; every later month uses the names.",
      "Their own login: sign in as accountant@kitwise.demo (password kitwise-demo). It sees every screen and changes only the books.",
    ],
    see: ["The file balances to the cent, and receivable and payable lines carry the customer or vendor, as QuickBooks wants."],
    ask: "export last month for the accountant",
  },
];

/** Buy, stock, sell, deliver, collect: the sample wholesaler, Tidewater Restaurant Supply. */
const TRADING: Step[] = [
  {
    title: "A customer asks for a price",
    where: { href: "/quotes/new", label: "New quote" },
    doing: [
      "Customer Corner Table Cafe. Add CUP-HOT-12, quantity 12, and LID-HOT, quantity 12.",
      "Leave the prices blank: 12 cases lands on the 10+ break, so the cups come in at $89 instead of $96 and the lids at $54 instead of $59.",
      "Create quote, open Print / PDF to see what the customer gets, then Mark sent.",
    ],
    see: [
      "Estimated cost and gross margin on the right come from what the cases cost you.",
      "The Gantry Hotel has contract prices of its own: quote it wine glasses and the price is $46, not $52.",
    ],
  },
  {
    title: "Orders from the web",
    where: { href: "/settings/connections", label: "Connections" },
    doing: [
      "Today shows New orders from outside: two came in on Tidewater's order page overnight and one from Shopify.",
      "Open the order page from Connections and order a few cases as a new restaurant: it arrives as a draft, with the customer added from the email.",
      "Open a draft, check it and press Confirm.",
    ],
    see: ["Each order says where it came from. The page shows what is available, so nobody orders what is promised to someone else."],
    ask: "web orders",
  },
  {
    title: "Take the order",
    where: { href: "/quotes", label: "Quotes" },
    doing: [
      "Open the quote for Mariner's Brewing Taproom (pint glasses, rocks glasses, bar towels).",
      "Won it? Type their PO number and press Accept and create sales order, then Confirm on the order.",
      "Now open the draft order for Old Mill Pizza and press Confirm.",
    ],
    see: [
      "Confirm checks the credit limit and whether the customer is on hold.",
      "Old Mill Pizza stops: that customer is on credit hold. An owner can override from the order.",
    ],
    ask: "confirm this (on the order)",
  },
  {
    title: "See what you cannot fill",
    where: { href: "/orders/backorders", label: "Backorders" },
    doing: [
      "Two customers are waiting: The Gantry Hotel for wine glasses, Lowcountry Catering for clamshell containers.",
      "Each line shows what the shelf covers now, what is short, and the purchase order that will fill it.",
    ],
    see: [
      "The glassware is on a confirmed purchase order, due in a few days.",
      "The clamshells are late: the date is red, and Today carries a reminder to chase the supplier.",
      "Stock goes to the earliest promise first, so nobody jumps the queue by accident.",
    ],
    ask: "what's late",
  },
  {
    title: "Buy what is short",
    where: { href: "/purchasing/shortages", label: "What to buy" },
    doing: [
      "What to buy lists every product under its reorder point or short for an open order, with the usual supplier and the last cost.",
      "Tick what you want and press Create POs: one purchase order per supplier.",
      "Open a new PO, press Mark sent and copy the email draft to the supplier.",
    ],
    see: ["Suggested quantities top up to the reorder quantity, less what is already on order."],
  },
  {
    title: "Receive the delivery",
    where: { href: "/purchasing", label: "Purchase orders" },
    doing: [
      "Open the ClearView Glass purchase order: wine glasses and pint glasses.",
      "In the Receive card set the quantity per line, the location and the packing slip number, and press Receive.",
      "Tick Record the vendor bill now to enter the supplier's invoice in the same step.",
    ],
    see: [
      "Stock goes up and the wine glass line drops off Backorders.",
      "Receiving posts Inventory and Accrued purchases; the bill moves it to Payables.",
    ],
    ask: "receive this (on the PO)",
    phone: ["On /go sign in as Andre Wilkins, PIN 2222. Receive, then the ClearView Glass PO, or scan the QR code on its printout.", "Change a quantity with the big minus and plus if the delivery is short, and tap Received."],
  },
  {
    title: "Ship what you have",
    where: { href: "/orders", label: "Sales orders" },
    doing: [
      "Open the hotel's order. It is partially shipped: the first delivery went out with what was on the shelf.",
      "With the glass in, press Ship in full from MAIN with Invoice it too ticked.",
      "For a part delivery use Pack a shipment and set the quantities; the rest stays open.",
      "Print the packing list from the shipment.",
    ],
    see: ["Stock drops, the order moves to shipped, and cost of goods posts at what the glasses cost you."],
    ask: "ship this",
    phone: ["Print the pick list from the order: it says where each line is (some stock is on the mezzanine). Scan its code on /go to open the order.", "Lines are set to what is left to ship, up to what is on the shelf. Tap Ship."],
  },
  {
    title: "Get paid",
    where: { href: "/invoices/receive", label: "Receive payment" },
    doing: [
      "Pick the customer, enter the amount and reference, and apply it across their open invoices.",
      "Dockside Diner is behind: open the customer and print a statement to send with the call.",
    ],
    see: ["Cash is posted, the invoice is paid, and receivables aging on Reports goes down."],
    ask: "who owes us",
    phone: ["Customers see their own invoices, statement and tracking in the portal. On a customer's page press See the portal as this customer."],
  },
  {
    title: "Read the supplier's bill, then pay it",
    where: { href: "/bills", label: "Vendor bills" },
    doing: [
      "Summit Smallwares' bill for yesterday's delivery is not in yet: press Try a sample bill. It is made from that delivery and read like a real one, beside the PDF: each line matched to its PO line by their part number, and the cutting boards billed above the PO price, pointed out.",
      "Press Record the bill. Open it and press Pay with the amount and date.",
    ],
    see: [
      "The difference on the cutting boards goes to cost of goods sold; the bill keeps their PDF and a link to its purchase order and receipt.",
      "Payables aging goes down when it is paid, and so does cash.",
    ],
  },
  {
    title: "Count the shelf",
    where: { href: "/inventory/counts", label: "Cycle counts" },
    doing: [
      "Cycle counts: weekly sheets for two months, one counted yesterday waiting for review, and today's sheet of what is due.",
      "Open the one in review, send the ticked lines back or press Post. Print shelf labels from Stock locations.",
    ],
    see: ["The ledger posts the value of each difference. Accuracy shows by place, main floor and mezzanine, and trends on Today."],
    ask: "count accuracy",
    phone: ["On /go tap Count and open today's sheet, or scan a shelf label and press Count this place.", "Type what is there, line by line. The sheet is blind: the book never shows."],
  },
  {
    title: "See what is worth a look",
    where: { href: "/", label: "Today" },
    doing: [
      "Worth a look on Today lists what is likely to go wrong, each with the numbers behind it: Lowcountry Catering paying more slowly than it used to, a Summit Smallwares order likely to be late going by its last deliveries, cups selling faster than their reorder points allow for.",
      "Not now puts one aside for two weeks. Ask the assistant: sales by customer this quarter. The answer is a chart with how it was worked out; Pin to Today keeps it here.",
    ],
    see: ["Nothing here changes a record: each flag links to the customer, order or product it is about."],
    ask: "anything I should know",
  },
  {
    title: "Look at the books",
    where: { href: "/books/reports", label: "Reports" },
    doing: ["Profit and loss, margin by customer, receivables and payables aging, cash flow.", "Open the Ledger: every entry links to the receipt, shipment, invoice or payment that caused it."],
    see: ["Nobody did bookkeeping; buying and selling did it."],
    ask: "how are we doing",
  },
];

/** Quote, do the work, bill it, collect: the sample contractor, Brightline Electric. */
const SERVICES: Step[] = [
  {
    title: "Quote the job",
    where: { href: "/quotes/new", label: "New quote" },
    doing: [
      "Customer Hawthorne Dental. Add EV-L2, quantity 2: two Level 2 chargers at $1,600 each.",
      "Add INSPECT, quantity 1, for the safety inspection.",
      "Create quote, open Print / PDF, then Mark sent.",
    ],
    see: ["Your standard terms print at the bottom: 30% deposit to schedule, balance on completion.", "Services have a price and no stock, so nothing is reserved or shipped."],
  },
  {
    title: "Win it and start a project",
    where: { href: "/quotes", label: "Quotes" },
    doing: [
      "Open the quote for Riverbend HOA: parking lot lighting, $18,600.",
      "Under Won it? leave Fixed price, type their PO number and a due date, and press Accept and start a project.",
    ],
    see: ["The quote total becomes the project's budget and each quote line becomes a task.", "The quote is accepted and linked to the project."],
  },
  {
    title: "Plan the work",
    where: { href: "/projects", label: "Projects" },
    doing: [
      "Open the new project. Under Details set the budget hours; add or reorder tasks in the Tasks card.",
      "Press Start when the crew is on site. Put on hold parks it without losing anything.",
    ],
    see: ["Fixed price and time and materials are the same project; only the way it bills differs."],
  },
  {
    title: "Log the day",
    where: { href: "/time", label: "Time & expenses" },
    doing: [
      "Log time: the person, the project, the date, the hours and what was done. Press Log.",
      "Or start a timer when the work starts and stop it when it ends; it rounds to six minutes.",
      "The week's timesheet below shows every person by day.",
    ],
    see: ["Each entry keeps the bill rate and the cost rate of the day it was logged, so a later pay rise does not rewrite old jobs."],
    ask: "log 6 hours on PRJ-00012",
    phone: [
      "On /go sign in as Marcus Bell, PIN 2222. Projects lists the jobs he worked on lately first.",
      "Open one: Start the timer on arrival, Stop when leaving. Add an expense with a photo of the receipt; the photo is kept with it.",
    ],
  },
  {
    title: "Add materials and costs",
    where: { href: "/projects", label: "Projects" },
    doing: [
      "On the project, Expenses: what it was, the amount, and whether the customer pays for it.",
      "On a time and materials job a billable expense is invoiced at cost plus the project's markup, 15% here.",
    ],
    see: ["Cost so far at the top is labor at cost plus expenses."],
  },
  {
    title: "Watch the job while it runs",
    where: { href: "/projects", label: "Projects" },
    doing: [
      "The Projects list shows hours, cost, billed, unbilled and margin for every job, with a count of those over budget.",
      "Open EV chargers, guest parking: about 65 hours against 44 budgeted, in red, because the trench hit rock.",
    ],
    see: ["You find out while there is still time to send a change order, not when the job closes.", "Today lists open projects by due date and anything over its budget."],
    ask: "over budget",
  },
  {
    title: "Bill it",
    where: { href: "/projects", label: "Projects" },
    doing: [
      "Time and materials: open Tenant fit-out, second floor. Invoice what is unbilled shows the hours and expenses waiting; press Invoice.",
      "Fixed price: open Classroom wing lighting controls. Under Bill progress enter an amount and a description such as 30% at rooms 7 to 12, then Create invoice.",
    ],
    see: [
      "A time and materials invoice has one line per person and rate, plus materials at cost and markup.",
      "The hours and expenses are marked billed. Void the invoice and they go back on the unbilled list.",
    ],
    ask: "invoice PRJ-00006",
  },
  {
    title: "Get paid",
    where: { href: "/invoices/receive", label: "Receive payment" },
    doing: ["Pick the customer, enter the amount and reference, and apply it to their open invoices.", "Blue Ridge Brewing's final retrofit invoice is overdue: print a statement from the customer's page."],
    see: ["Cash is posted and receivables aging on Reports goes down."],
    ask: "who owes us",
  },
  {
    title: "Close the job",
    where: { href: "/projects", label: "Projects" },
    doing: ["On a finished project press Mark complete. No more time can be logged against it; Reopen undoes that.", "Filter the Projects list to complete to compare margins job by job."],
    see: ["The canning line and the corridor lighting made good money; the LED retrofit made the least. That is next year's pricing."],
  },
  {
    title: "Look at the books",
    where: { href: "/books/reports", label: "Reports" },
    doing: ["Profit and loss, receivables aging and cash flow.", "Supplier statements, rent and vans are in Vendor bills; payroll is a journal entry every two weeks."],
    see: ["Revenue is what you invoiced. Hours logged but not invoiced are on the Projects screen, not yet in the books."],
    ask: "how are we doing",
  },
];

/** Open, sell, close, reorder: the sample café, Second Street Coffee. */
const COUNTER: Step[] = [
  {
    title: "The menu and its recipes",
    where: { href: "/items", label: "Menu & stock" },
    doing: [
      "Open Latte 12 oz. Its recipe is what one uses: 0.018 kg of espresso beans, 0.24 L of milk, a cup, a lid and a sleeve.",
      "The Cost card adds it up: about $0.84 to make, $4.95 on the board, 83% margin.",
      "A new drink is New product, Kind: Made here, a price, then its recipe line by line.",
    ],
    see: ["Pastries are bought in and sold as they are, so they have a cost and no recipe.", "Change what milk costs you and every drink that uses it shows a new cost and margin."],
  },
  {
    title: "Order from your suppliers",
    where: { href: "/purchasing/shortages", label: "What to buy" },
    doing: [
      "What to buy lists every ingredient and supply under its reorder point, set here at three days of use.",
      "Tick the lines and press Create POs: one order per supplier.",
    ],
    see: ["Tomorrow's milk is already ordered: it is on Purchase orders, sent, due tomorrow."],
  },
  {
    title: "Take the morning delivery",
    where: { href: "/purchasing", label: "Purchase orders" },
    doing: [
      "Open the Meadowbrook Dairy order. In the Receive card check the quantities against the delivery note and press Receive.",
      "Tick Record the vendor bill now and the dairy's invoice is entered in the same step.",
    ],
    see: ["Milk on the shelf goes up, and the bill waits in Vendor bills until you pay it."],
    ask: "receive this (on the PO)",
  },
  {
    title: "Enter the day at close",
    where: { href: "/sales/new", label: "Enter a day" },
    doing: [
      "Type how many of each item sold, from your till's end-of-day item report.",
      "Enter the cash you counted and the card total. Should be in the till is the sales plus tax.",
      "Press Post the day.",
    ],
    see: ["One entry for the whole day, not one per cup.", "If cash and card do not add up to the sales, the difference is recorded as over or short."],
  },
  {
    title: "See what the day did",
    where: { href: "/sales", label: "Daily sales" },
    doing: [
      "Open the entry you just posted. Sales, Stock used, Gross margin and Till are across the top.",
      "What sold lists each item with what it used and its margin.",
      "In the books shows the entries: sales and sales tax, the cost of what was used, and any cash over or short.",
    ],
    see: ["Every latte took its recipe off the shelf: beans, milk, cup, lid, sleeve.", "Made a mistake? Void the day and enter it again; stock and the books go back."],
  },
  {
    title: "Read the week",
    where: { href: "/sales", label: "Daily sales" },
    doing: [
      "Daily sales shows the last 30 days as bars, the best sellers and the margin.",
      "Today shows the last day entered, the last seven days and what is running low.",
    ],
    see: ["Two days stand out and both carry a note: closed at noon for a burst water main, and a market day with a line out of the door."],
    ask: "best sellers",
  },
  {
    title: "Count the shelf and write off waste",
    where: { href: "/inventory", label: "Inventory" },
    doing: ["Open a product and press Adjust / count.", "Enter what is really there and a reason: waste, spoiled, staff drinks."],
    see: ["The difference posts to the books at cost, so waste shows in the margin instead of hiding in it."],
    ask: "stock of MILK-WHOLE",
  },
  {
    title: "Pay your suppliers",
    where: { href: "/bills", label: "Vendor bills" },
    doing: ["Vendor bills lists what you owe by due date: the dairy, the bakery, the roaster, the rent.", "Open one and press Pay with the amount and date."],
    see: ["Payables go down and so does cash."],
  },
  {
    title: "A catering order on account",
    where: { href: "/orders/new", label: "New order" },
    doing: [
      "Customer Tidewell Software: 24 butter croissants and 24 blueberry muffins, promised tomorrow. Create order; it is confirmed straight away.",
      "When it goes out, Ship in full with Invoice it too ticked.",
      "Receive payment when their check arrives.",
    ],
    see: ["Counter sales are paid at the till; an office that pays monthly gets an invoice with terms."],
  },
  {
    title: "Keep the machine running",
    where: { href: "/maintenance", label: "Maintenance" },
    doing: ["The espresso machine has a weekly backflush and a 90-day descale. The descale is overdue and shows on Today.", "Press Done today and the next date moves on."],
    see: ["A food handler certificate about to expire shows on People the same way."],
  },
  {
    title: "Look at the books",
    where: { href: "/books/reports", label: "Reports" },
    doing: ["Profit and loss for the month.", "Sales tax shows what you collected and owe for the period."],
    see: ["Nobody did bookkeeping; closing the till did it."],
    ask: "how are we doing",
  },
];

export type PathId = "make" | "trade" | "serve" | "counter";

export type Path = {
  id: PathId;
  /** The kind of business this path is for. */
  type: BusinessType;
  tab: string;
  title: string;
  description: string;
  /** The sample company the steps refer to. */
  sample: string;
  minutes: number;
  steps: Step[];
  done: string;
};

export const PATHS: Path[] = [
  {
    id: "make",
    type: "manufacturer",
    tab: "Manufacturing",
    title: "Quote to cash, start to finish",
    description: "One job through the whole system. Read a step, click through to the screen, come back for the next.",
    sample: "Northline Kitting & Assembly",
    minutes: 25,
    steps: STEPS,
    done: "Drafts you no longer want can be deleted from their own page (quotes, orders, work orders and purchase orders with nothing received, shipped or billed). Anything further along is cancelled or closed so the paper trail stays.",
  },
  {
    id: "trade",
    type: "wholesaler",
    tab: "Trading",
    title: "Buy, stock, sell, collect",
    description: "One order from price to payment, with the purchase that fills it. Read a step, click through, come back.",
    sample: "Tidewater Restaurant Supply",
    minutes: 20,
    steps: TRADING,
    done: "Quotes, orders and purchase orders with nothing received, shipped or billed can be deleted from their own page. Anything further along is cancelled or closed so the paper trail stays.",
  },
  {
    id: "serve",
    type: "services",
    tab: "Services",
    title: "Quote the job, do it, bill it",
    description: "One job from quote to payment, with the hours and materials in between. Read a step, click through, come back.",
    sample: "Brightline Electric",
    minutes: 20,
    steps: SERVICES,
    done: "A project with no time, expenses or invoices can be deleted from its own page. A time entry or expense can be removed until it has been invoiced.",
  },
  {
    id: "counter",
    type: "cafe",
    tab: "Café or shop",
    title: "From the morning delivery to the evening till",
    description: "One day and one week in a shop that sells over the counter. Read a step, click through, come back.",
    sample: "Second Street Coffee",
    minutes: 15,
    steps: COUNTER,
    done: "A day entered wrongly is voided from its own page and entered again; nothing is edited in place, so the trail stays.",
  },
];

/** The walkthrough that fits a kind of business; makers who sell online and mixed businesses follow the manufacturing path. */
export function pathFor(type: BusinessType | string | undefined): Path {
  return PATHS.find((p) => p.type === type || p.id === type) ?? PATHS[0];
}
