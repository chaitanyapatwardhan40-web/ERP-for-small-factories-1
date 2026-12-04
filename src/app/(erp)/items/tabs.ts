import { keepsStock, labelsFor, type Modes } from "@/lib/modes";

/** Tabs across the item screens; work centers only for companies that make things. */
export function itemTabs(modes: Modes) {
  return [
    { href: "/items", label: modes.make ? "Items" : labelsFor(modes).items },
    ...(modes.make ? [{ href: "/items/work-centers", label: "Work centers" }] : []),
    ...(keepsStock(modes) ? [{ href: "/items/locations", label: "Locations" }] : []),
  ];
}
