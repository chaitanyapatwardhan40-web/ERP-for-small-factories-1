/**
 * The walkthroughs: one full cycle per kind of business, each on its own
 * sample company. Shared by the Walkthrough screen, Help and the assistant.
 */
import type { BusinessType } from "@/lib/modes";
import { SAMPLE_FACTORY, SAMPLE_JOB_SHOP } from "./samples";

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
      "Leave the price blank: Helix has a price list, and 30 lands on the 25+ break at $280.",
      "Valid for 30 days, terms as you like. Create quote.",
      "Open Print / PDF to see what the customer gets, then Mark sent.",
    ],
    see: [
      "The line's cost comes from the kit’s BOM and routing at the quantity quoted: material, labour at each work center's rate, outside work and overhead, with the setup spread over the 30. The margin is in view as you quote.",
      "Editing a sent quote bumps its revision; the customer-facing print shows it.",
    ],
    ask: "mark Q-00003 sent",
  },
  {
    title: "Win it",
    where: { href: "/quotes", label: "Quotes" },
    doing: ["On the quote: Won it? Type the customer’s PO number and press Won it: make the order and the jobs."],
    see: [
      "The quote is accepted and linked to the order; the lead is won.",
      "The order is confirmed after the credit check against Helix’s $75,000 limit (owners can override a hold), and sits in the backlog on Today.",
      "The kit is a make item, so it has its work order for 30, due on the promise date. Won it fills that date in: the lead time quoted, or the day the load allows when that is later.",
    ],
    ask: "Q-00003 won",
  },
  {
    title: "Plan the work",
    where: { href: "/orders", label: "Sales orders" },
    doing: [
      "Open the order: its Work orders card has the job made when the quote was won. Open the work order: materials come from the BOM, operations from the routing (pick, kit and label, final check).",
      "Materials short of stock are amber, with a link to What to buy.",
      "The Operations card gives each step its days, and says when the job is done and can ship. Schedule lists every work center's steps in the order they will run.",
    ],
    see: [
      "The order is in production, and its Work orders card tracks completion and operations as the job moves.",
      "The order's When it can ship card sets the job's date against the date promised.",
    ],
    ask: "when can we ship 10 KIT-ROBOT-ARM",
  },
  {
    title: "Buy what is short",
    where: { href: "/purchasing/shortages", label: "What to buy" },
    doing: [
      "Press Create POs: one purchase order per vendor, costs from each vendor’s price list.",
      "On a PO: Mark sent, copy the email draft, then Receive when the goods arrive (per-line location, lot number, the cert if one came, packing slip).",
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
      "Issuing moves component cost into WIP; each hour clocked adds labour at the work center's rate, the rate the quote used, and overhead goes on at completion.",
      "Completion puts 30 kits into stock at actual cost and clears WIP. The work order shows the actual unit cost.",
      "Next at each work center, at the top of Shop floor, is what each one runs next, in the order the schedule gives.",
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
      "On the order: Pack a shipment from MAIN, untick Ship now and Create shipment. On the shipment, Shipping label: weigh the box, Get prices, pick UPS, FedEx or USPS and Buy label, then Print label.",
      "Press Ship now. Or Ship in full from the order with carrier and tracking typed in, with Invoice it too ticked.",
      "Print the packing list and the certificate of conformance from the shipment. Paperwork lists the certs and inspections behind what is on it.",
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
      "If you did not invoice with the shipment, open the shipment and press Create invoice under Invoice this shipment.",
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
    title: "A customer's build: their parts, their BOM",
    where: { href: "/items", label: "Items & BOMs" },
    doing: [
      "Open PC-200, the pump controller Northline builds for Helix. Its bill of materials has six lines: three marked customer's, which Helix sends, and three Northline buys. The customer's parts cost nothing here: the $23.84 rolled-up cost is Northline's own material, labour and overhead.",
      "Press Revisions and import. Revision A was replaced by B when Helix added a label and two screws. Press Use a sample sheet to read revision C: it is in Helix's part numbers, and each line is matched to a part here.",
      "What changes shows it: the screws go from 6 to 8, one part is added and one is gone. The added part is not a part here yet: leave it as a new part Helix supplies, and press Save the revision.",
    ],
    see: [
      "Revision C is in force. B stays on file, and the two open jobs keep it: a job is built to the revision it was created with. A real sheet is kept with the part under Documents and drawings.",
    ],
  },
  {
    title: "Take in the customer's parts",
    where: { href: "/work-orders/clear", label: "Clear to build" },
    doing: [
      "Clear to build lists the open jobs in the order they are due. WO-00112, twelve controllers, is clear. WO-00113, twenty more, waits for 14 boards and 14 displays to come from Helix: 18 of each are here, and the first job takes 12.",
      "The boards arrive. Click HX-PCBA-220 and, under The customer's part, type 14 received, their lot (HX-L2318 will do) and their packing list number. Press Receive from customer.",
      "Do the same for 14 of HX-DISP-35.",
    ],
    see: [
      "Both jobs are clear to build. What to buy never listed these parts: they sat under Waiting on customers until they came.",
      "Inventory counts them and marks them customer's. The stock value and the inventory account did not move, and still tie to the cent.",
    ],
    ask: "waiting on customers",
  },
  {
    title: "Pick the kit",
    where: { href: "/work-orders/clear", label: "Clear to build" },
    doing: [
      "On WO-00112 press Pick the kit. Each part shows the place to pull it from and, for the boards, the lot: the oldest first.",
      "Type what was pulled where it differs, and press Picked.",
    ],
    see: [
      "Everything is issued to the job from the places and lots shown, and the job is released to the floor. The job's material cost is $100.08: the enclosures, glands and screws. Helix's parts added nothing.",
      "A kit that is short can be picked in part: the job says what is still to pull and where it is coming from.",
    ],
    ask: "clear to build",
    phone: ["On /go open the job and tap Pick the kit: the same list, one place at a time, with what was pulled typed on the spot."],
  },
  {
    title: "Build it, number it, ship it",
    where: { href: "/work-orders", label: "Work orders" },
    doing: [
      "On WO-00112, record the labour on its three steps, and under Inspections record Final: kits.",
      "Complete work order with 12 good. The serial numbers count up from PC2-0013; type another first number, or every number, when Helix sets them.",
      "On the order, SO-00123: Pack a shipment. The oldest units go unless you name the ones going. Create shipment.",
      "Open Cert of conformance from the shipment.",
    ],
    see: [
      "The certificate lists the serial numbers PC2-0013 to PC2-0024, Helix's own number for the controller, the BOM revision the job was built to, and each part used, Helix's marked supplied by customer.",
      "Lots and certs, Serial numbers, finds any unit: its job, its revision, its shipment.",
      "The shipment's cost of goods is what Northline put in. Helix's boards, displays and labels came in, were used and left without one entry in the ledger.",
    ],
    ask: "serial PC2-0001",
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

/** A part never made before, from the request to the job: the sample job shop. */
const JOBSHOP: Step[] = [
  {
    title: "A request comes in",
    where: { href: "/crm", label: "Leads" },
    doing: [
      "Open the Tern Marine lead: Erik wants 50 more TM-3301 cleat brackets, and a price on a new part, TM-3410 rev A, at 10 and 25. The drawing came with his email.",
      "Press New quote on the lead. Tern is already a customer, so it goes straight to a quote with Tern picked.",
    ],
    see: ["The lead moves to quoting and keeps a link to the quote."],
    ask: "follow up with Tern Marine tomorrow: send the TM-3410 quote",
  },
  {
    title: "Price the repeat part from its history",
    where: { href: "/quotes/new", label: "New quote" },
    doing: ["Line 1: pick TM-3301, quantity 50, margin 32. Press Quantities and history under the line."],
    see: [
      "The price is the part's own, $47.74; the cost comes from its routing and material at 50, the setup shared by the 50.",
      "Under the line: it last sold to Tern for $47.74 each, 50 off, and its last finished job, 25 off, took 5.9 h against 6.09 h estimated, step by step. Quote it again knowing both.",
    ],
    ask: "history TM-3301",
  },
  {
    title: "Estimate the new part",
    where: { href: "/quotes/new", label: "New quote" },
    doing: [
      "+ Add line and leave its item on New part or a charge. Description Rail mount, stainless; part no TM-3410; rev A; quantity 10; margin 35.",
      "Press Build the estimate. + Material: pick SHEET-304-16 and type 30 in Parts from one.",
      "+ Step for each: LASER, Laser cut, 0.3 h setup, 2 min a part; BRAKE, Form, 0.5 h, 3 min; WELD, Weld, 0.75 h, 12 min; Outside processing, Passivate, $1.75 a part at Great Lakes Anodizing; INSP, Inspect, 0.25 h, 2 min.",
      "+ Quantity: 25. If you have the drawing, choose it on the Drawing line. Create quote.",
    ],
    see: [
      "The line's material, labour, outside and overhead come from the estimate at 10: $93.08 each at 35%. At 25 the setup is shared by 25, so each part is $75.08. Both show under the line.",
      "Nothing is added to Items yet. The part waits on the quote until it is won.",
    ],
  },
  {
    title: "Attach the drawing and send it",
    where: { href: "/quotes", label: "Quotes" },
    doing: [
      "On the quote's Drawings card, attach the drawing to TM-3410, or press Use a sample drawing.",
      "Print / PDF shows each part number and revision and both prices for TM-3410. Mark sent, or Email the quote.",
    ],
    see: ["A request for a part never made before is a sent quote in a few minutes, with its drawing kept on the line."],
    ask: "mark this sent (on the quote)",
  },
  {
    title: "Give it a date",
    where: { href: "/quotes", label: "Quotes" },
    doing: [
      "On the quote, When could it ship gives each line the first day it could leave if Erik ordered today.",
      "Press Use these lead times to quote those, or keep the lead times you typed.",
    ],
    see: [
      "Each line says what its date rests on: the sheet on the shelf, each step's days at its work center, and the passivator's five days.",
      "The dates stand behind the jobs that cannot wait and ahead of the ones that can: nothing on time is made late by them.",
    ],
    ask: "when can we ship 50 TM-3301",
  },
  {
    title: "Win it",
    where: { href: "/quotes", label: "Quotes" },
    doing: ["Erik sends PO TM-4630 for 50 TM-3301 and 25 TM-3410. On the quote: Won it? Type the PO number, pick 25 for line 2, leave the promise date as offered, and press Won it: make the order and the jobs."],
    see: [
      "TM-3410 is now in Items at rev A with its routing, its material and its drawing. Its standard cost, $48.80, is the quote's cost at 25.",
      "The order is confirmed, and each part has its work order with the steps and material from the quote, due the day promised. Nothing was typed twice.",
    ],
    ask: "this won (on the quote)",
  },
  {
    title: "See when it will run",
    where: { href: "/schedule", label: "Schedule" },
    doing: [
      "Open Schedule. Each work center lists its steps in the order they will run, with the days; the two new jobs are in the queues, not released yet.",
      "The pump shafts for Brightwater are in red: they are still at the passivator the day after they are due. The top of the page says what is left on them.",
      "At CNC mills (2), drag the T-slot nuts (for stock) above Pinecrest's sensor housings: the housings' day at the mills moves later. Press Back to due-date order.",
      "Two jobs for stock wait for 6061 plate nobody has ordered. What to buy lists it.",
    ],
    see: [
      "Every date is worked out again from each work center's hours a day, the days the shop works, the material and the vendors' days.",
      "Today flags the job that will miss its date. The order's own page sets when it can ship against the date promised.",
    ],
    ask: "late jobs",
    phone: ["On /go, Jobs lists each work center's next jobs in the same order: the top three are what it runs next."],
  },
  {
    title: "Run the job",
    where: { href: "/work-orders", label: "Work orders" },
    doing: [
      "Open the TM-3410 work order: its drawing is on it. Press Release to floor, then Issue all. Materials shows the heat of stainless sheet the job took, with its mill cert.",
      "On Shop floor, clock Jen Park on Laser cut and Form and Mike Kowalski on Weld; clock out with the good quantity.",
      "Passivate goes out. Under Outside processing press Send out: the PO to Great Lakes Anodizing is raised and marked sent, 25 at $1.75. Packing slip prints what goes in the box.",
      "When the parts are back press Receive back, attach the passivator's cert if you have a file, and Receive back.",
    ],
    see: ["Each hour adds labour at the work center's rate. Receiving the parts back reports the step done and puts its cost on the job."],
    ask: "clock in Jen Park on WO-00052",
    phone: ["Print the traveler and scan a step on /go: sign in as Jen Park, PIN 5555, tap Start, then Done with the good quantity."],
  },
  {
    title: "Something is not right",
    where: { href: "/quality/ncrs", label: "NCRs" },
    doing: [
      "Two brackets show weld undercut at inspection. Open an NCR: in process, TM-3410, quantity 2, on the job. Set the disposition to rework.",
      "The list also has the housings Pinecrest sent back with a bronze tint, open with the anodizer.",
    ],
    see: ["Open NCRs show on Quality and count against the vendor's rating."],
  },
  {
    title: "Take in bar with its heat number",
    where: { href: "/purchasing", label: "Purchase orders" },
    doing: [
      "Open the sent PO to Lakeshore Metals. Bar is bought by the bar and kept by the inch: each line says 24 bars at the bar's price, and 3,456 in under it.",
      "In Receive, type the heat number from each tag (H52031 and H52032 will do) and press Receive. Leave one blank and the page asks first: that bar could not be traced to a cert.",
      "The mill cert goes on the same line when it came with the bar, or later on the heat under Lots & certs.",
    ],
    see: [
      "3,456 in of each bar is on the shelf under its heat, at the bar's price an inch. On Inventory, stock and the inventory account still tie to the cent.",
      "What to buy counts bars on order as inches, and says how many bars or bags to order, never a part of one.",
    ],
    ask: "heat H40915",
    phone: ["On /go, Receive opens the same PO: the tablet asks for the heat number and takes a photo of the cert."],
  },
  {
    title: "Ship, bill and check the job",
    where: { href: "/orders", label: "Sales orders" },
    doing: [
      "On the TM-3410 work order, under Inspections, press Record final inspection and record it. Then Complete the work order with 25 good.",
      "On the order: Pack a shipment from MAIN (it starts at the 25 TM-3410 on the shelf). Untick Ship now, to look at the paperwork before the parts leave, and Create shipment.",
      "On the shipment, Paperwork lists the mill cert of the sheet's heat and the inspection, and the passivator's cert if you attached one. Click each one: it opens. Cert of conformance puts them on one page.",
      "Press Ship now, then Create invoice. Email the certificate and records sends Erik one link to all of it.",
      "Open the work order again: Did we make money sets what it cost against the $1,220.05 the quote said 25 would cost.",
    ],
    see: [
      "Anything an auditor would ask for and is missing shows under Not on file, before the parts leave: the passivator's cert, if none was attached.",
      "The next time Tern asks for TM-3410, its line shows this job's hours against the estimate, and the price it sold for.",
    ],
  },
];

export type PathId = "make" | "jobshop";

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
    tab: "Contract manufacturing",
    title: "Quote to cash, start to finish",
    description: "One job through the whole system, then a build from a customer's own parts. Read a step, click through to the screen, come back for the next.",
    sample: SAMPLE_FACTORY,
    minutes: 35,
    steps: STEPS,
    done: "Drafts you no longer want can be deleted from their own page (quotes, orders, work orders and purchase orders with nothing received, shipped or billed). Anything further along is cancelled or closed so the paper trail stays.",
  },
  {
    id: "jobshop",
    type: "machining",
    tab: "Job shop",
    title: "Quote a new part, win it, make it",
    description: "A request for a part never made before, through the quote, the date, the job, its paperwork and the invoice. Read a step, click through, come back.",
    sample: SAMPLE_JOB_SHOP,
    minutes: 30,
    steps: JOBSHOP,
    done: "Drafts you no longer want can be deleted from their own page. A part made from a won quote stays in Items like any other: mark it obsolete if it will not be made again.",
  },
];

/** Shops that make parts to their customers' drawings follow the job-shop path; everyone else, the manufacturing one. */
const JOB_SHOP_TYPES = ["machining", "fabrication", "molding", "other"];

/** The walkthrough that fits a kind of business. */
export function pathFor(type: BusinessType | string | undefined): Path {
  const byId = PATHS.find((p) => p.id === type);
  if (byId) return byId;
  return JOB_SHOP_TYPES.includes(String(type)) ? PATHS[1] : PATHS[0];
}
