import type { BusinessType, ShopType } from "@/lib/modes";
import { SAMPLE_FACTORY, SAMPLE_JOB_SHOP } from "./samples";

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
    pitch: "A part you have never made is quoted from its drawing in minutes: the stock it is cut from, each step's setup and run time, prices at each quantity. A part you have made before is quoted from what it sold for and how its last job really ran. Win it, and the part, its routing, the order and the job are made in one click.",
    loop: [
      { step: "Quote", detail: "A new part from its drawing, step by step; a repeat part from its last price and its last job's hours; and the day it could ship, from the load on the floor." },
      { step: "Win", detail: "One click makes the part, its routing and material, the order and the job, after the credit check." },
      { step: "Job", detail: "A work order with its traveler and a day for every step; material that is short becomes a purchase order, in the bars and boxes it is bought in." },
      { step: "Run", detail: "Each machine's next jobs on a tablet; clock on and off each step; send a step out to a vendor and receive it back on the job; record the first article and the final inspection." },
      { step: "Ship", detail: "Packing list and a certificate of conformance that names the heats; the mill certs, the vendors' certs and the inspection reports open from the shipment. Partial shipments allowed." },
      { step: "Bill", detail: "Invoice from the shipment; the job's estimate against what it really cost." },
    ],
    screens: [
      { href: "/quotes", label: "Quotes", what: "Estimate a new part from its drawing, price it at several quantities, and see a repeat part's history." },
      { href: "/items", label: "Items & BOMs", what: "Parts, material bought by the bar and kept by the inch, routings with setup and run times, and the cost roll-up." },
      { href: "/work-orders", label: "Work orders", what: "Material with its heats, steps, outside work, hours and the actual cost of each job." },
      { href: "/shop-floor", label: "Shop floor", what: "The tablet screen: clock on and off a step, or scan the traveler." },
      { href: "/schedule", label: "Schedule", what: "When each step will run and each job will finish, from each work center's hours a day. Drag a queue to change its order; jobs that will be late turn red." },
      { href: "/quality", label: "Quality", what: "Inspections, nonconformances, corrective actions and gauge calibration." },
      { href: "/lots", label: "Lots & certs", what: "Every heat with its mill cert, and where it went: the jobs it was issued to and the shipments it left on." },
    ],
    setUp: "Sign-up makes work centers for your kind of shop (saw, mills, lathes, deburr and inspection; or laser, shear, brake and welding; or presses and trim), each with a starting rate you change, plus first-article and final inspection plans.",
    firstHour: ["Check the work centers and the rates sign-up made.", "Import your customers and parts from a spreadsheet, or quote the next part you are asked for from its drawing.", "Win the quote and follow the job to an invoice."],
    sample: {
      type: "machining",
      name: SAMPLE_JOB_SHOP,
      kind: "a machine and fabrication shop",
      line: "A machine and fabrication shop: six repeat customers, their parts made again and again, anodizing and powder coat sent out.",
      look: ["A quote out for a part never made before, with its estimate, its drawing and the day it could ship.", "A repeat part's last price, and its last job's hours against the estimate.", "The schedule: a queue at the mills, four jobs out at vendors, and one that will miss its date.", "A shipment's paperwork: the mill cert, the outside vendor's cert and the inspection reports, each one click away.", "A job running over its hours, and an NCR open with the anodizer."],
    },
    notYet: [
      "The schedule plans work centers, not people, and two machines in one work center as one that runs twice the hours.",
      "A new revision of a part you already make is quoted on the part as it stands; revise its BOM and routing by hand when it is won.",
      "Offcuts are not tracked: a remnant that goes back on the rack is a count adjustment.",
      "Sampling tables by lot size are not built: an inspection plan's sample size is typed in.",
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
    pitch: "A build is the customer's bill of materials, some of it their own parts, and your steps. Kitwise reads their BOM from their spreadsheet, counts their parts and keeps them off your books, says which jobs are clear to build today, and puts each unit's serial number on the certificate that ships with it.",
    loop: [
      { step: "Quote", detail: "Cost from the BOM and routing, your own parts and labour, with price breaks by quantity." },
      { step: "Order", detail: "The customer's PO, read from the PDF or typed in." },
      { step: "Plan", detail: "One work order per build, on the BOM revision in force; what is short becomes one purchase order per vendor, or a list of what the customer has still to send." },
      { step: "Build", detail: "Pick the kit to the job from the places and lots shown, clock labour on a tablet, inspect, and number each unit." },
      { step: "Ship", detail: "Packing list and certificate of conformance with the serial numbers, the lots and the BOM revision built to." },
      { step: "Bill", detail: "Invoice from the shipment; the margin by job and by customer." },
    ],
    screens: [
      { href: "/items", label: "Items & BOMs", what: "Parts, assemblies, routings and the cost roll-up; a BOM revision read from the customer's spreadsheet and set against the one in force; the parts a customer supplies." },
      { href: "/work-orders", label: "Work orders", what: "Material, steps, labour and actual cost for each build." },
      { href: "/work-orders/clear", label: "Clear to build", what: "The open jobs with every part on the shelf today, what the rest wait for, and the kit to pick for each." },
      { href: "/purchasing/shortages", label: "What to buy", what: "Everything short for open builds, one purchase order per vendor, and apart from it what customers have still to send." },
      { href: "/shop-floor", label: "Shop floor", what: "The tablet screen: clock on and off a step, or scan the traveler." },
      { href: "/quality", label: "Quality", what: "Inspections, nonconformances, corrective actions and gauge calibration." },
      { href: "/lots", label: "Lots & certs", what: "Customers' lots, and every serial number with its job, its BOM revision and the shipment it left on." },
      { href: "/orders", label: "Sales orders", what: "Did we make money on each order: the quote against the actual cost." },
    ],
    setUp: "Sign-up makes kitting, assembly, wire, test, pack and inspection work centers, each with a starting rate you change, plus first-article and final inspection plans.",
    firstHour: ["Check the work centers and the rates sign-up made.", "Import your customers and parts, and read one customer's bill of materials from their spreadsheet.", "Quote one build, accept it, and follow the work order to an invoice."],
    sample: {
      type: "manufacturer",
      name: SAMPLE_FACTORY,
      kind: "a kitting and assembly shop",
      line: "A kitting shop with three programs and about 120 orders in every state.",
      look: ["A build for Helix from their own boards and displays: twelve clear to build, twenty waiting for parts Helix has yet to send.", "The first twelve shipped, with their serial numbers on the certificate.", "The schedule: each work center's next jobs with their days.", "Job margins on Reports."],
    },
    notYet: [
      "A part the customer supplies and you also buy is kept as two parts.",
      "A BOM line is one part: approved alternates and manufacturer part numbers are not built.",
      "A finished unit is numbered. The serial numbers of the boards and modules built into it are not kept, and a unit coming back is not tracked against its number.",
      "No EDI with large customers.",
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
  return GUIDES.find((g) => g.types.includes(type as BusinessType) || g.slug === type) ?? GUIDES[1];
}

/** Whether a guide is one of the public ones (/for/<slug>). */
export function isPublicGuide(g: Guide): boolean {
  return GUIDES.includes(g);
}

/** Who a guide is for, as a plural: "job shops", "contract manufacturers". */
export function audience(g: Guide): string {
  return g.title.replace(/^Kitwise for /, "");
}
