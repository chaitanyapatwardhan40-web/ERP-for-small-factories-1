import type { Role } from "@/lib/db/schema";

/** Permission matrix. Keep it boring: five roles, a handful of capabilities. */
const CAPS: Record<string, Role[]> = {
  "master.edit": ["owner", "office"],
  "sales.edit": ["owner", "office"],
  "purchasing.edit": ["owner", "office"],
  "inventory.edit": ["owner", "office", "shop"],
  "inventory.post_counts": ["owner", "office"],
  "production.edit": ["owner", "office", "shop"],
  "shopfloor.clock": ["owner", "office", "shop"],
  "quality.edit": ["owner", "office", "shop"],
  "books.edit": ["owner", "accountant"],
  "books.view": ["owner", "accountant", "office"],
  "settings.edit": ["owner"],
  "billing.manage": ["owner"],
  "crm.edit": ["owner", "office"],
  "maintenance.edit": ["owner", "office", "shop"],
  "projects.edit": ["owner", "office"],
  "time.log": ["owner", "office", "shop"],
  "retail.edit": ["owner", "office", "shop"],
  "documents.edit": ["owner", "office", "shop"],
  "notes.add": ["owner", "office", "shop", "accountant"],
  "views.edit": ["owner", "office", "shop", "accountant"],
  /** Putting a flag on Today aside for a while. */
  "flags.dismiss": ["owner", "office", "accountant"],
};

/**
 * Roles that look and do not change: read-only sees everything and changes
 * nothing; the accountant sees everything and changes only the books. The
 * server refuses their changes either way; the layout also stops offering them.
 */
export function lookOnly(role: Role): "all" | "books" | null {
  if (role === "readonly") return "all";
  if (role === "accountant") return "books";
  return null;
}

export function can(role: Role, cap: keyof typeof CAPS | string): boolean {
  const allowed = CAPS[cap];
  if (!allowed) return role === "owner";
  return allowed.includes(role);
}
