import { describe, expect, it } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parentOf } from "./back-link";

const APP = path.resolve(import.meta.dirname, "../../app");
const ID = "0b6f9a52-3c1e-4a7d-9f20-5d8e1c4b7a63";

/** The page file a path renders, found the way the router finds it: a literal folder first, then a [param] folder. */
function pageFor(href: string): string | null {
  const [pathname] = href.split("?");
  const roots = pathname.startsWith("/go") ? [APP] : [path.join(APP, "(erp)")];
  for (const root of roots) {
    let dir = root;
    let found = true;
    for (const seg of pathname.split("/").filter(Boolean)) {
      if (existsSync(path.join(dir, seg))) dir = path.join(dir, seg);
      else {
        const param = readdirSync(dir).find((d) => /^\[[^.\]]+\]$/.test(d));
        if (!param) {
          found = false;
          break;
        }
        dir = path.join(dir, param);
      }
    }
    if (found && existsSync(path.join(dir, "page.tsx"))) return dir;
  }
  return null;
}

/** Every page under a folder, as a path with a sample id in each [param]. */
function pagesUnder(dir: string, prefix: string): string[] {
  const out: string[] = [];
  if (existsSync(path.join(dir, "page.tsx"))) out.push(prefix || "/");
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const seg = /^\[.+\]$/.test(d.name) ? (d.name === "[kind]" ? "wo" : ID) : d.name;
    out.push(...pagesUnder(path.join(dir, d.name), `${prefix}/${seg}`));
  }
  return out;
}

describe("the Back button's way up", () => {
  it("takes a printed document back to the record it came from", () => {
    expect(parentOf(`/print/traveler/${ID}`)?.href).toBe(`/work-orders/${ID}`);
    expect(parentOf(`/print/statement/${ID}`)?.href).toBe(`/customers/${ID}`);
    expect(parentOf(`/print/pick/order/${ID}`)?.href).toBe(`/orders/${ID}`);
    expect(parentOf(`/print/pick/wo/${ID}`)?.href).toBe(`/work-orders/${ID}`);
    expect(parentOf("/print/labels", `kind=location&id=${ID}`)?.href).toBe("/items/locations");
    expect(parentOf("/print/labels", `id=${ID}`)?.href).toBe(`/items/${ID}`);
    expect(parentOf("/print/labels", `ids=${ID},${ID}`)?.href).toBe("/items");
  });

  it("takes a phone screen back to its list, a list to the home screen, and stops at home", () => {
    expect(parentOf("/go")).toBeNull();
    expect(parentOf("/go/counts")?.href).toBe("/go");
    expect(parentOf(`/go/count/${ID}`)?.href).toBe("/go/counts");
    expect(parentOf(`/go/ship/o/${ID}`)?.href).toBe("/go/ship");
    expect(parentOf(`/go/op/${ID}`)?.href).toBe("/go/jobs");
    expect(parentOf(`/go/item/${ID}`)?.href).toBe("/go");
  });

  it("goes nowhere from a page in the menu, and up from a record", () => {
    expect(parentOf("/")).toBeNull();
    expect(parentOf("/orders")).toBeNull();
    expect(parentOf(`/orders/${ID}`)?.href).toBe("/orders");
  });

  it("never points at a page that does not exist", () => {
    const pages = [...pagesUnder(path.join(APP, "(erp)", "print"), "/print"), ...pagesUnder(path.join(APP, "go"), "/go")];
    expect(pages.length).toBeGreaterThan(20);
    for (const p of pages) {
      const up = parentOf(p, p.startsWith("/print/labels") ? `id=${ID}` : "");
      if (p === "/go") continue;
      expect(up, p).not.toBeNull();
      expect(pageFor(up!.href), `${p} goes up to ${up!.href}`).not.toBeNull();
    }
  });
});
