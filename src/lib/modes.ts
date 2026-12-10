import type { OrgSettings } from "@/lib/db/schema/platform";
import { withinEdition } from "@/lib/editions";

/**
 * One core, switched by what a company does. A mode turns screens, Today
 * cards, item fields and assistant commands on or off; it never deletes data.
 * Kitwise is sold to shops that make to order (job shops and contract
 * manufacturers), so a new company starts with make and stock on; serve and
 * the trading-only setup remain for companies set up before, and stay hidden.
 */
export type Modes = {
  /** We make or assemble things: BOMs, routings, work orders, shop floor, quality, machines. */
  make: boolean;
  /** We keep stock and ship it: inventory, what to buy, shipments. */
  stock: boolean;
  /** We do projects or services: projects, time, expenses, progress billing. */
  serve: boolean;
  /** We sell online: the order page and Shopify (under Connections). */
  sellOnline: boolean;
};

/** The kinds of shop sign-up asks about; each starts with its own work centers (src/lib/shops.ts). */
export type ShopType = "machining" | "fabrication" | "molding" | "assembly" | "other";

/** What a company said it does: a shop type, or one of the older trades kept for companies set up before. */
export type BusinessType = ShopType | "manufacturer" | "wholesaler" | "services" | "online";

/** Every shop starts the same way: it makes things and keeps stock. */
export const SHOP_MODES: Modes = { make: true, stock: true, serve: false, sellOnline: false };

export const SHOP_TYPES: { id: ShopType; label: string; blurb: string }[] = [
  { id: "machining", label: "We machine parts", blurb: "CNC mills and lathes, turning, grinding: parts to the customer's drawing." },
  { id: "fabrication", label: "We fabricate", blurb: "Sheet metal, laser and press brake, welding, structural steel." },
  { id: "molding", label: "We mold parts", blurb: "Injection or rubber molding: tools, presses and the work after the press." },
  { id: "assembly", label: "We assemble or build to print", blurb: "Contract manufacturing, kitting, cable and box builds, electronics." },
  { id: "other", label: "Another kind of shop", blurb: "Made to order or to stock: start with Assembly and Inspection, and rename them." },
];

const TYPE_MODES: Record<BusinessType, Modes> = {
  machining: SHOP_MODES,
  fabrication: SHOP_MODES,
  molding: SHOP_MODES,
  assembly: SHOP_MODES,
  other: SHOP_MODES,
  manufacturer: SHOP_MODES,
  wholesaler: { make: false, stock: true, serve: false, sellOnline: false },
  services: { make: false, stock: false, serve: true, sellOnline: false },
  online: { make: true, stock: true, serve: false, sellOnline: true },
};

export const BUSINESS_TYPE_IDS = Object.keys(TYPE_MODES) as [BusinessType, ...BusinessType[]];

export function isShopType(t: unknown): t is ShopType {
  return SHOP_TYPES.some((s) => s.id === t);
}

/** The parts a kind of business starts with. */
export function modesForType(t: BusinessType | undefined): Modes {
  return TYPE_MODES[t ?? "other"] ?? SHOP_MODES;
}

/** Companies set up before modes existed behave as a maker who keeps stock. */
export const DEFAULT_MODES: Modes = SHOP_MODES;

/** The parts a company has switched on, within what its version allows (src/lib/editions.ts). */
export function modesOf(settings: OrgSettings | null | undefined): Modes {
  const m = { ...DEFAULT_MODES, ...(settings?.modes ?? {}) };
  return withinEdition({ make: !!m.make, stock: !!m.stock, serve: !!m.serve, sellOnline: !!m.sellOnline }, settings?.edition);
}

export function businessTypeOf(settings: OrgSettings | null | undefined): BusinessType {
  const t = settings?.businessType as string | undefined;
  return t && t in TYPE_MODES ? (t as BusinessType) : "manufacturer";
}

/** Words that change by trade; everything else keeps one name. */
export function labelsFor(m: Modes) {
  return {
    items: m.make ? "Items & BOMs" : m.stock ? "Products" : "Products & services",
    itemsTitle: m.make ? "Items, BOMs and routings" : m.stock ? "Products" : "Products and services",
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
  return m.make || m.stock || m.sellOnline;
}

/** How an item's type reads in this trade: without work orders a "make" item is put together when it ships. */
export function typeLabel(type: string, m: Modes): string {
  if (m.make) return type;
  return ({ make: "made here", buy: "bought in", service: "service", phantom: "bundle" } as Record<string, string>)[type] ?? type;
}
