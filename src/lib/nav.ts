import { labelsFor, type Modes } from "@/lib/modes";

/** `modes`: shown when any of them is on. `unless`: left out of the menu when any of them is on (the screen still opens). */
export type NavItem = { href: string; label: string; modes?: ModeKey[]; unless?: ModeKey[] };
export type NavGroup = { label: string; items: NavItem[] };
type ModeKey = keyof Modes;

/**
 * Every screen in the menu. An item with `modes` shows when any of those
 * modes is on; an item without shows for everyone.
 */
export const NAV: NavGroup[] = [
  {
    label: "",
    items: [
      { href: "/", label: "Today" },
      { href: "/walkthrough", label: "Walkthrough" },
      { href: "/help", label: "Help" },
    ],
  },
  {
    label: "Sell",
    items: [
      { href: "/crm", label: "Leads" },
      { href: "/customers", label: "Customers" },
      { href: "/quotes", label: "Quotes" },
      { href: "/orders", label: "Sales orders", modes: ["make", "stock", "sellOnline"] },
      { href: "/orders/backorders", label: "Backorders", modes: ["stock", "sellOnline"], unless: ["retail", "make"] },
      { href: "/sales", label: "Daily sales", modes: ["retail"] },
    ],
  },
  {
    label: "Projects",
    items: [
      { href: "/projects", label: "Projects", modes: ["serve"] },
      { href: "/time", label: "Time & expenses", modes: ["serve"] },
    ],
  },
  {
    label: "Make",
    items: [
      { href: "/items", label: "Items & BOMs", modes: ["make"] },
      { href: "/work-orders", label: "Work orders", modes: ["make"] },
      { href: "/schedule", label: "Schedule", modes: ["make"] },
      { href: "/shop-floor", label: "Shop floor", modes: ["make"] },
    ],
  },
  {
    label: "Buy & stock",
    items: [
      { href: "/items", label: "Products", modes: ["stock", "serve", "retail", "sellOnline"] },
      { href: "/vendors", label: "Vendors" },
      { href: "/purchasing", label: "Purchase orders" },
      { href: "/purchasing/shortages", label: "What to buy", modes: ["make", "stock", "retail", "sellOnline"] },
      { href: "/inventory", label: "Inventory", modes: ["make", "stock", "retail", "sellOnline"] },
      { href: "/inventory/counts", label: "Cycle counts", modes: ["make", "stock", "retail", "sellOnline"] },
    ],
  },
  {
    label: "Ship & bill",
    items: [
      { href: "/shipments", label: "Shipments", modes: ["make", "stock", "sellOnline"] },
      { href: "/invoices", label: "Invoices" },
      { href: "/bills", label: "Vendor bills" },
    ],
  },
  {
    label: "Books",
    items: [
      { href: "/books", label: "Ledger" },
      { href: "/books/reports", label: "Reports" },
      { href: "/summary", label: "Number questions" },
      { href: "/books/wip", label: "WIP & unbilled", modes: ["make", "serve"] },
      { href: "/books/accounts", label: "Chart & rules" },
    ],
  },
  {
    label: "Quality",
    items: [
      { href: "/quality", label: "Inspections", modes: ["make"] },
      { href: "/quality/ncrs", label: "NCRs & CAPAs", modes: ["make"] },
      { href: "/quality/gauges", label: "Gauges", modes: ["make"] },
    ],
  },
  {
    label: "People & machines",
    items: [
      { href: "/people", label: "Employees" },
      { href: "/maintenance", label: "Maintenance", modes: ["make", "retail"] },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/documents", label: "Documents" },
      { href: "/import", label: "Import data" },
      { href: "/go", label: "Front line (phones)" },
      { href: "/settings/connections", label: "Connections" },
      { href: "/settings/api", label: "API and webhooks" },
      { href: "/settings/billing", label: "Billing" },
      { href: "/settings", label: "Settings" },
    ],
  },
];

/** The menu for a company: off-mode screens dropped, duplicate hrefs collapsed, labels fitted to the trade. */
export function navFor(modes: Modes): NavGroup[] {
  const seen = new Set<string>();
  const labels = labelsFor(modes);
  return NAV.map((g) => ({
    label: g.label === "People & machines" && !modes.make && !modes.retail ? "People" : g.label === "Buy & stock" && !modes.make && !modes.stock && !modes.retail && !modes.sellOnline ? "Buy" : g.label === "Ship & bill" && !modes.make && !modes.stock && !modes.sellOnline ? "Bill" : g.label,
    items: g.items
      .filter((i) => !i.modes || i.modes.some((m) => modes[m]))
      .filter((i) => !i.unless?.some((m) => modes[m]))
      .filter((i) => (seen.has(i.href) ? false : (seen.add(i.href), true)))
      .map((i) => (i.href === "/items" ? { ...i, label: labels.items } : i.href === "/orders" ? { ...i, label: labels.orders } : i.href === "/people" ? { ...i, label: labels.employees } : i)),
  })).filter((g) => g.items.length);
}

/** True when a path belongs to a screen the company has switched off. */
export function hiddenByModes(pathname: string, modes: Modes): boolean {
  const all = NAV.flatMap((g) => g.items);
  const matches = all.filter((i) => i.href !== "/" && (pathname === i.href || pathname.startsWith(`${i.href}/`)));
  if (!matches.length) return false;
  const longest = Math.max(...matches.map((i) => i.href.length));
  const best = matches.filter((i) => i.href.length === longest);
  return best.every((i) => i.modes && !i.modes.some((m) => modes[m]));
}
