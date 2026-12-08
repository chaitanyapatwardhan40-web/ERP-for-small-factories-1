"use client";

import { usePathname } from "next/navigation";
import Link from "@/components/ui/link";
import { NAV } from "@/lib/nav";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a record under each section is called, for "Back to order" on sub-pages. */
const RECORD: Record<string, string> = {
  orders: "order",
  quotes: "quote",
  purchasing: "purchase order",
  "work-orders": "work order",
  invoices: "invoice",
  shipments: "shipment",
  bills: "bill",
  customers: "customer",
  vendors: "vendor",
  items: "item",
  crm: "lead",
  people: "employee",
  maintenance: "machine",
  books: "entry",
  quality: "inspection",
  documents: "document",
};

/** A printed document goes back to the record it was printed from. */
const PRINTED: Record<string, string> = {
  coc: "shipments",
  count: "inventory/counts",
  invoice: "invoices",
  order: "orders",
  packlist: "shipments",
  po: "purchasing",
  quote: "quotes",
  statement: "customers",
  traveler: "work-orders",
};

/** On the phone screens a record goes back to its list, and a list to the home screen. */
const ON_THE_FLOOR: Record<string, string> = {
  count: "/go/counts",
  ship: "/go/ship",
  project: "/go/projects",
  wo: "/go/jobs",
  op: "/go/jobs",
  po: "/go/receive",
};

/** Where "back" goes from a path: the list it belongs to, or the record above a sub-page. */
export function parentOf(pathname: string, search = ""): { href: string; label: string } | null {
  const segs = pathname.split("/").filter(Boolean);
  if (!segs.length) return null;
  if (segs[0] === "go") {
    if (segs.length === 1) return null;
    return { href: (segs.length > 2 && ON_THE_FLOOR[segs[1]]) || "/go", label: "Back" };
  }
  if (segs[0] === "print") {
    const [, kind, a, b] = segs;
    if (kind === "pick" && b) return { href: a === "wo" ? `/work-orders/${b}` : `/orders/${b}`, label: "Back" };
    if (kind === "labels") {
      const q = new URLSearchParams(search);
      const id = q.get("id");
      return { href: q.get("kind") === "location" ? "/items/locations" : id && UUID.test(id) ? `/items/${id}` : "/items", label: "Back" };
    }
    if (kind && a && PRINTED[kind]) return { href: `/${PRINTED[kind]}/${a}`, label: "Back" };
    return { href: "/", label: "Today" };
  }
  const nav = NAV.flatMap((g) => g.items);
  if (nav.some((n) => n.href === pathname)) return null;
  const parentSegs = segs.slice(0, -1);
  const href = parentSegs.length ? `/${parentSegs.join("/")}` : "/";
  const direct = nav.find((n) => n.href === href);
  if (direct) return direct;
  if (parentSegs.length && UUID.test(parentSegs[parentSegs.length - 1])) {
    return { href, label: `Back to ${RECORD[parentSegs[0]] ?? "record"}` };
  }
  const above = nav
    .filter((n) => n.href !== "/" && pathname.startsWith(`${n.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return above ?? { href: "/", label: "Today" };
}

export function BackLink({ crumbs }: { crumbs?: { href: string; label: string }[] }) {
  const pathname = usePathname();
  const trail = crumbs?.length ? crumbs : [parentOf(pathname)].filter((c): c is { href: string; label: string } => !!c);
  if (!trail.length) return null;
  return (
    <div className="no-print mb-1.5 flex items-center gap-1 text-[13px] text-ink-2">
      <Link href={trail[0].href} className="inline-flex items-center gap-1 hover:text-ink" title="Back">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10 3 5 8l5 5" />
        </svg>
        {trail[0].label}
      </Link>
      {trail.slice(1).map((c) => (
        <span key={c.href} className="flex items-center gap-1">
          <span className="text-ink-3">/</span>
          <Link href={c.href} className="hover:text-ink">
            {c.label}
          </Link>
        </span>
      ))}
    </div>
  );
}
