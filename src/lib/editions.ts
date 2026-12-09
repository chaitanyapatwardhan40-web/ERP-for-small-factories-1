import type { BusinessType, Modes } from "@/lib/modes";
import { PRICING } from "@/lib/pricing";

/**
 * The versions a company can pay for. Each one lets a company switch on only
 * its own parts; Everything lets it switch on all of them. Prices come from
 * the environment, one per version, so they change without a new build
 * (NEXT_PUBLIC_PRICE_TRADE and so on; NEXT_PUBLIC_PRICE_MONTHLY when unset).
 */
export const EDITIONS = ["trade", "make", "services", "counter", "everything"] as const;
export type Edition = (typeof EDITIONS)[number];
export type Part = keyof Modes;

const RAW_PRICES: Record<Edition, string | undefined> = {
  trade: process.env.NEXT_PUBLIC_PRICE_TRADE,
  make: process.env.NEXT_PUBLIC_PRICE_MAKE,
  services: process.env.NEXT_PUBLIC_PRICE_SERVICES,
  counter: process.env.NEXT_PUBLIC_PRICE_COUNTER,
  everything: process.env.NEXT_PUBLIC_PRICE_EVERYTHING,
};

export const EDITION_INFO: Record<Edition, { label: string; who: string; parts: Part[]; includes: string }> = {
  trade: { label: "Trade", who: "Wholesalers, distributors and parts sellers who buy and resell", parts: ["stock", "sellOnline"], includes: "Selling, purchasing, stock by place and lot, backorders, shipping and labels, invoicing, the books, the order page and Shopify" },
  make: { label: "Make", who: "Job shops, kitting, assembly and makers who also sell online", parts: ["make", "stock", "sellOnline"], includes: "Everything in Trade, plus bills of materials, routings, work orders, the shop floor, quality and machines" },
  services: { label: "Services", who: "Contractors, installers, agencies and repair firms", parts: ["serve"], includes: "Quotes, projects, time and expenses with a timer, progress and time-and-materials billing, the books" },
  counter: { label: "Counter", who: "Cafés, bakeries and shops that sell over the counter", parts: ["retail", "stock"], includes: "The day's sales in one entry, recipes that use up stock, supplier orders, the books" },
  everything: { label: "Everything", who: "A business that does several of these", parts: ["make", "stock", "serve", "retail", "sellOnline"], includes: "Every part: making, stock and trade, projects and time, counter sales, selling online" },
};

/** Each part in a few words, for messages. */
export const PART_WORDS: Record<Part, string> = { make: "making things", stock: "keeping stock", serve: "projects and services", retail: "counter sales", sellOnline: "selling online" };

export function editionPrice(e: Edition): number {
  const n = Number(RAW_PRICES[e]);
  return Number.isFinite(n) && n > 0 ? n : PRICING.monthly;
}

export function isEdition(v: unknown): v is Edition {
  return typeof v === "string" && (EDITIONS as readonly string[]).includes(v);
}

/** The version a new company starts its trial on, from what it said it does. */
export function editionForType(t: BusinessType | undefined): Edition {
  switch (t) {
    case "wholesaler":
      return "trade";
    case "manufacturer":
    case "online":
      return "make";
    case "services":
      return "services";
    case "cafe":
      return "counter";
    default:
      return "everything";
  }
}

export function allows(e: Edition | undefined, part: Part): boolean {
  return !e || EDITION_INFO[e].parts.includes(part);
}

/** The parts a company has on, less any its version does not include. */
export function withinEdition(m: Modes, e: Edition | undefined): Modes {
  if (!e) return m;
  return { make: m.make && allows(e, "make"), stock: m.stock && allows(e, "stock"), serve: m.serve && allows(e, "serve"), retail: m.retail && allows(e, "retail"), sellOnline: m.sellOnline && allows(e, "sellOnline") };
}

/** The smallest version that holds every part a company has on (to suggest an upgrade). */
export function editionFor(m: Modes): Edition {
  const on = (Object.keys(m) as Part[]).filter((k) => m[k]);
  return EDITIONS.find((e) => on.every((p) => EDITION_INFO[e].parts.includes(p))) ?? "everything";
}
