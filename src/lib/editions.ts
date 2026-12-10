import type { BusinessType, Modes } from "@/lib/modes";
import { PRICING } from "@/lib/pricing";

/**
 * What a company pays for. Kitwise is sold as one plan for shops ("make"), at
 * one monthly price (NEXT_PUBLIC_PRICE_MONTHLY, $349 until it is set). The
 * other versions stay for companies set up before December 2026 and for the
 * operator; sign-up, pricing and Billing offer only the plan.
 */
export const EDITIONS = ["make", "trade", "services", "everything"] as const;
export type Edition = (typeof EDITIONS)[number];
export type Part = keyof Modes;

/** The plan new companies start on and pay for. */
export const PLAN: Edition = "make";

export const EDITION_INFO: Record<Edition, { label: string; who: string; parts: Part[]; includes: string }> = {
  make: {
    label: "Kitwise",
    who: "Job shops and contract manufacturers",
    parts: ["make", "stock", "sellOnline"],
    includes: "Quotes, orders, BOMs and routings, work orders, the schedule and shop floor, purchasing, stock, quality, machines, shipping, invoicing and the books",
  },
  trade: { label: "Trade", who: "Wholesalers and distributors who buy and resell", parts: ["stock", "sellOnline"], includes: "Selling, purchasing, stock by place and lot, backorders, shipping and labels, invoicing, the books" },
  services: { label: "Services", who: "Contractors, installers and repair firms", parts: ["serve"], includes: "Quotes, projects, time and expenses, progress and time-and-materials billing, the books" },
  everything: { label: "Everything", who: "A company that uses several parts", parts: ["make", "stock", "serve", "sellOnline"], includes: "Every part: making, stock, projects and time, selling online" },
};

/** Each part in a few words, for messages. */
export const PART_WORDS: Record<Part, string> = { make: "making things", stock: "keeping stock", serve: "projects and services", sellOnline: "selling online" };

/** One price for every version: the plan's. Companies on an older version pay the same. */
export function editionPrice(e?: Edition): number {
  void e;
  return PRICING.monthly;
}

export function isEdition(v: unknown): v is Edition {
  return typeof v === "string" && (EDITIONS as readonly string[]).includes(v);
}

/** The version a new company starts its trial on, from what it said it does: a shop is on the plan. */
export function editionForType(t: BusinessType | undefined): Edition {
  switch (t) {
    case "wholesaler":
      return "trade";
    case "services":
      return "services";
    default:
      return PLAN;
  }
}

export function allows(e: Edition | string | undefined, part: Part): boolean {
  return !e || !isEdition(e) || EDITION_INFO[e].parts.includes(part);
}

/** The parts a company has on, less any its version does not include. */
export function withinEdition(m: Modes, e: Edition | string | undefined): Modes {
  if (!e) return m;
  return { make: m.make && allows(e, "make"), stock: m.stock && allows(e, "stock"), serve: m.serve && allows(e, "serve"), sellOnline: m.sellOnline && allows(e, "sellOnline") };
}

/** The smallest version that holds every part a company has on (a company from before versions). */
export function editionFor(m: Modes): Edition {
  const on = (Object.keys(m) as Part[]).filter((k) => m[k]);
  return EDITIONS.find((e) => on.every((p) => EDITION_INFO[e].parts.includes(p))) ?? "everything";
}
