import type { OrgSettings } from "@/lib/db/schema/platform";
import { withinEdition } from "@/lib/editions";

/**
 * One core, switched by trade. A mode turns screens, Today cards, item
 * fields and assistant commands on or off; it never deletes data.
 */
export type Modes = {
  /** We make or assemble things: BOMs, routings, work orders, shop floor, quality, machines. */
  make: boolean;
  /** We buy and resell or keep stock: inventory, shortages, shipments. */
  stock: boolean;
  /** We do projects or services: projects, time, expenses, progress billing. */
  serve: boolean;
  /** We sell over the counter: daily sales from the till; a product with a recipe uses up its ingredients. */
  retail: boolean;
  /** We sell online (order intake arrives in checkpoint 6). */
  sellOnline: boolean;
};

export type BusinessType = "manufacturer" | "wholesaler" | "services" | "cafe" | "online" | "other";

export const BUSINESS_TYPES: { id: BusinessType; label: string; blurb: string; modes: Modes }[] = [
  {
    id: "manufacturer",
    label: "We make or assemble things",
    blurb: "Job shops, kitting, assembly, fabrication. Bills of materials, routings, work orders, the shop floor.",
    modes: { make: true, stock: true, serve: false, retail: false, sellOnline: false },
  },
  {
    id: "wholesaler",
    label: "We buy and resell",
    blurb: "Trading, wholesale, distribution, parts. Purchasing, stock by location and lot, backorders.",
    modes: { make: false, stock: true, serve: false, retail: false, sellOnline: false },
  },
  {
    id: "services",
    label: "We do projects or services",
    blurb: "Contractors, installers, agencies, consultancies, repair. Projects, time and expenses, progress billing.",
    modes: { make: false, stock: false, serve: true, retail: false, sellOnline: false },
  },
  {
    id: "cafe",
    label: "We sell over the counter",
    blurb: "Cafés, bakeries, small restaurants, shops. The day's sales in one entry, recipes that use up stock, supplier orders.",
    modes: { make: false, stock: true, serve: false, retail: true, sellOnline: false },
  },
  {
    id: "online",
    label: "We make and sell online",
    blurb: "Makers and brands selling through a web store. Products, stock, orders, shipping, and web orders when they arrive.",
    modes: { make: true, stock: true, serve: false, retail: false, sellOnline: true },
  },
  {
    id: "other",
    label: "A mix, or something else",
    blurb: "Pick the parts you use; everything can be changed later in Settings.",
    modes: { make: true, stock: true, serve: true, retail: false, sellOnline: false },
  },
];

/** Companies set up before modes existed behave as a maker who keeps stock. */
export const DEFAULT_MODES: Modes = { make: true, stock: true, serve: false, retail: false, sellOnline: false };

/** The parts a company has switched on, within what its version allows (src/lib/editions.ts). */
export function modesOf(settings: OrgSettings | null | undefined): Modes {
  return withinEdition({ ...DEFAULT_MODES, ...(settings?.modes ?? {}) }, settings?.edition);
}

export function businessTypeOf(settings: OrgSettings | null | undefined): BusinessType {
  return settings?.businessType ?? "manufacturer";
}

/** Words that change by trade; everything else keeps one name. */
export function labelsFor(m: Modes) {
  return {
    items: m.make ? "Items & BOMs" : m.retail ? "Menu & stock" : m.stock ? "Products" : "Products & services",
    itemsTitle: m.make ? "Items, BOMs and routings" : m.retail ? "Menu and stock" : m.stock ? "Products" : "Products and services",
    item: m.make ? "item" : "product",
    /** The list of what goes into one of something. */
    bom: m.make ? "Bill of materials" : "Recipe",
    component: m.make ? "Component" : "Ingredient",
    orders: m.serve && !m.stock && !m.make ? "Orders" : "Sales orders",
    employees: m.make ? "Employees" : "People",
  };
}

/** Whether the company keeps anything on a shelf. */
export function keepsStock(m: Modes): boolean {
  return m.make || m.stock || m.retail || m.sellOnline;
}

/** How an item's type reads in this trade: a café does not "make" a latte on a work order. */
export function typeLabel(type: string, m: Modes): string {
  if (m.make) return type;
  return ({ make: "made here", buy: "bought in", service: "service", phantom: "bundle" } as Record<string, string>)[type] ?? type;
}
