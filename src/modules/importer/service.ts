import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accounts, bomLines, bomRevisions, contacts, customerPrices, customers, employees, invoiceLines, invoices, items, locations, vendorBillLines, vendorBills, vendors, workCenters, type Address } from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { addDays, round4, today } from "@/lib/money";
import { normalizeCode, normalizeName } from "@/lib/similar";
import { moveStock } from "@/modules/inventory/service";
import { ensureOpeningBalanceAccount, postEvent, postJournal } from "@/modules/books/service";
import { ENTITIES, JOIN, inferItemType, type EntityKind, type Mapping } from "./mapping";
import { splitAddress, toDate, toNumber } from "./parse";
import { planTrialBalance } from "./trial-balance";

export type ImportResult = { created: number; updated: number; skipped: number; errors: string[]; notes: string[] };

export type ImportOptions = {
  /** The day the opening balances are as of: open documents and the trial balance post on it. */
  asOf?: string;
  /** Trial balance: the account chosen for each row (an account id, "new", "skip" or "auto"). */
  targets?: Record<number, string>;
  /** Where the file came from, for memos ("QuickBooks Online"). */
  system?: string;
};

type Actor = { orgId: string; userId: string };

/** A field's value; a joined mapping ("Bill to 2 + Bill to 3") gives the columns one per line. */
export const get = (row: Record<string, string>, mapping: Mapping, key: string) => {
  const h = mapping[key];
  if (!h) return undefined;
  if (h.includes(JOIN)) {
    const v = h
      .split(JOIN)
      .map((c) => row[c]?.trim())
      .filter(Boolean)
      .join("\n");
    return v || undefined;
  }
  return row[h]?.trim() || undefined;
};

/** Terms as a number of days: "Net 30", "30", "N45", "Due on receipt" (0), or a Sage terms code ("30" in "02 - Net 30"). */
export function termsDays(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const s = v.toLowerCase();
  if (/receipt|cod|cash|immediate|due now/.test(s)) return 0;
  const m = s.match(/(\d+)\s*(days?)?\s*$/) ?? s.match(/net\s*(\d+)/) ?? s.match(/(\d+)/);
  return m ? Number(m[1]) : undefined;
}

/** A part bought in another unit than it is stocked in, when the file gives both the unit and how many stock units it holds. */
function boughtAs(uom: string, purchaseUom: string | undefined, factor: number | undefined): { purchaseUom?: string; purchaseFactor?: number } {
  const other = purchaseUom?.trim().toLowerCase();
  if (!other || other === uom.trim().toLowerCase() || !(Number(factor) > 0) || Number(factor) === 1) return {};
  return { purchaseUom: other, purchaseFactor: Number(factor) };
}

function yes(v: string | undefined): boolean {
  return /^(y|yes|true|1|x|on)$/i.test((v ?? "").trim());
}

/** The address a row describes: one column split up, with any separate columns winning. */
export function addressOf(row: Record<string, string>, mapping: Mapping): Address | null {
  const whole = splitAddress(get(row, mapping, "address"));
  const a: Address = {
    line1: get(row, mapping, "line1") ?? whole.line1,
    line2: get(row, mapping, "line2") ?? whole.line2,
    city: get(row, mapping, "city") ?? whole.city,
    state: get(row, mapping, "state") ?? whole.state,
    postalCode: get(row, mapping, "postalCode") ?? whole.postalCode,
    country: get(row, mapping, "country") ?? whole.country,
  };
  for (const k of Object.keys(a) as (keyof Address)[]) if (!a[k]) delete a[k];
  return Object.keys(a).length ? a : null;
}

type Party = typeof customers.$inferSelect | typeof vendors.$inferSelect;

/** The customers or vendors on file, looked up by code, then by name with punctuation and suffixes set aside. */
export class PartyIndex {
  private rows: Party[] = [];
  private constructor(private kind: "customer" | "vendor") {}
  static async load(db: DbOrTx, orgId: string, kind: "customer" | "vendor") {
    const idx = new PartyIndex(kind);
    idx.rows = await db.select().from(kind === "customer" ? customers : vendors).where(eq((kind === "customer" ? customers : vendors).orgId, orgId));
    return idx;
  }
  find(key: string | undefined): Party | null {
    if (!key) return null;
    const code = normalizeCode(key);
    return this.rows.find((r) => normalizeCode(r.code) === code) ?? this.rows.find((r) => normalizeName(r.name) === normalizeName(key)) ?? null;
  }
  add(row: Party) {
    this.rows.push(row);
  }
}

/** Find a customer or vendor by code, then by name with punctuation and suffixes set aside. */
export async function findParty(db: DbOrTx, orgId: string, kind: "customer" | "vendor", key: string) {
  return (await PartyIndex.load(db, orgId, kind)).find(key);
}

async function keepContact(db: DbOrTx, orgId: string, partyType: "customer" | "vendor", partyId: string, name: string | undefined, email: string | undefined, phone: string | undefined) {
  if (!name) return;
  const clean = name.replace(/\s+/g, " ").trim();
  if (!clean) return;
  const [existing] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.orgId, orgId), eq(contacts.partyType, partyType), eq(contacts.partyId, partyId), eq(contacts.name, clean)));
  if (existing) return;
  await db.insert(contacts).values({ orgId, partyType, partyId, name: clean, email: email ?? null, phone: phone ?? null, primary: true });
}

/**
 * Import loading: write rows into the system idempotently.
 * Existing records (by code / SKU / name / number) are updated or skipped, not
 * duplicated, so a business can re-import a corrected sheet without fear.
 */
export async function runImport(db: DbOrTx, actor: Actor, kind: EntityKind, mapping: Mapping, rows: Record<string, string>[], opts: ImportOptions = {}): Promise<ImportResult> {
  const res: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
  const def = ENTITIES[kind];
  for (const f of def.fields) if (f.required && !mapping[f.key]) throw new Error(`Map the "${f.label}" column first`);
  const asOf = opts.asOf ?? today();
  const from = opts.system ? `from ${opts.system}` : "from the old system";

  if (kind === "open_invoices" || kind === "open_bills") return importOpenDocuments(db, actor, kind, mapping, rows, asOf, from, res);
  if (kind === "trial_balance") return importTrialBalance(db, actor, mapping, rows, asOf, from, opts, res);

  const index = await PartyIndex.load(db, actor.orgId, kind === "customers" || kind === "prices" ? "customer" : "vendor");
  let n = 0;
  for (const row of rows) {
    n++;
    try {
      if (kind === "customers" || kind === "vendors") {
        const name = get(row, mapping, "name");
        if (!name) {
          res.skipped++;
          continue;
        }
        const table = kind === "customers" ? customers : vendors;
        const code = get(row, mapping, "code");
        const existing = code ? (await db.select().from(table).where(and(eq(table.orgId, actor.orgId), eq(table.code, code))))[0] : index.find(name);
        const addr = addressOf(row, mapping);
        const email = get(row, mapping, "email")?.split(/[,;]/)[0].trim();
        const phone = get(row, mapping, "phone")?.split(/[,;\n]/)[0].trim();
        const common = {
          name,
          email: email ?? null,
          phone: phone ?? null,
          termsDays: termsDays(get(row, mapping, "termsDays")) ?? 30,
          website: get(row, mapping, "website") ?? null,
          notes: get(row, mapping, "notes") ?? null,
          updatedAt: new Date(),
        };
        let partyId: string;
        if (kind === "customers") {
          const values = { ...common, billingAddress: addr, creditLimit: toNumber(get(row, mapping, "creditLimit")) ?? 0, taxCertNo: get(row, mapping, "taxId") ?? null };
          if (existing) {
            await db.update(customers).set(values).where(eq(customers.id, existing.id));
            partyId = existing.id;
            res.updated++;
          } else {
            const [c] = await db.insert(customers).values({ orgId: actor.orgId, code: code ?? (await nextNumber(db, actor.orgId, "customer")), ...values }).returning();
            partyId = c.id;
            index.add(c);
            res.created++;
          }
        } else {
          const values = { ...common, leadTimeDays: Math.round(toNumber(get(row, mapping, "leadTimeDays")) ?? 14), address: addr, taxId: get(row, mapping, "taxId") ?? null, is1099: yes(get(row, mapping, "is1099")) };
          if (existing) {
            await db.update(vendors).set(values).where(eq(vendors.id, existing.id));
            partyId = existing.id;
            res.updated++;
          } else {
            const [v] = await db.insert(vendors).values({ orgId: actor.orgId, code: code ?? (await nextNumber(db, actor.orgId, "vendor")), ...values }).returning();
            partyId = v.id;
            index.add(v);
            res.created++;
          }
        }
        await keepContact(db, actor.orgId, kind === "customers" ? "customer" : "vendor", partyId, get(row, mapping, "contactName"), email, phone);
      } else if (kind === "items") {
        const sku = get(row, mapping, "sku") ?? get(row, mapping, "name");
        const name = get(row, mapping, "name") ?? sku;
        if (!sku || !name) {
          res.skipped++;
          continue;
        }
        const vendorName = get(row, mapping, "vendor");
        let preferredVendorId: string | null = null;
        if (vendorName) preferredVendorId = index.find(vendorName)?.id ?? null;
        const type = inferItemType(row, name, get(row, mapping, "type"));
        const values = {
          name,
          type,
          uom: (get(row, mapping, "uom") ?? "ea").toLowerCase(),
          standardCost: toNumber(get(row, mapping, "standardCost")) ?? 0,
          salesPrice: toNumber(get(row, mapping, "salesPrice")) ?? 0,
          reorderPoint: toNumber(get(row, mapping, "reorderPoint")) ?? 0,
          reorderQty: toNumber(get(row, mapping, "reorderQty")) ?? 0,
          leadTimeDays: Math.round(toNumber(get(row, mapping, "leadTimeDays")) ?? 0),
          preferredVendorId,
          drawingNumber: get(row, mapping, "drawingNumber") ?? null,
          revision: get(row, mapping, "revision") ?? "A",
          barcode: get(row, mapping, "barcode") ?? null,
          category: get(row, mapping, "category") ?? null,
          // Only when the file has it, so an update from a file without the column keeps what was set.
          ...(get(row, mapping, "batchSize") != null ? { batchSize: Math.max(1, toNumber(get(row, mapping, "batchSize")) ?? 1) } : {}),
          ...boughtAs(get(row, mapping, "uom") ?? "ea", get(row, mapping, "purchaseUom"), toNumber(get(row, mapping, "purchaseFactor"))),
          updatedAt: new Date(),
        };
        const [existing] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, sku)));
        let itemId: string;
        if (existing) {
          await db.update(items).set(values).where(eq(items.id, existing.id));
          itemId = existing.id;
          res.updated++;
        } else {
          const [created] = await db.insert(items).values({ orgId: actor.orgId, sku, ...values }).returning();
          itemId = created.id;
          res.created++;
        }
        const onHand = toNumber(get(row, mapping, "onHand"));
        if (onHand && onHand > 0 && !existing && type !== "service") {
          const [loc] = await db.select().from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.type, "stock")));
          if (loc) {
            await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId, locationId: loc.id, qty: onHand, unitCost: values.standardCost, type: "receipt", refType: "import", memo: "Opening stock from import", glEvent: "inventory.opening" });
          }
        }
      } else if (kind === "bom") {
        const parentSku = get(row, mapping, "parentSku");
        const componentSku = get(row, mapping, "componentSku");
        const qty = toNumber(get(row, mapping, "qty")) ?? 1;
        if (!parentSku || !componentSku) {
          res.skipped++;
          continue;
        }
        const [parent] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, parentSku)));
        const [comp] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, componentSku)));
        if (!parent) throw new Error(`parent ${parentSku} not found; import items first`);
        if (!comp) throw new Error(`component ${componentSku} not found; import items first`);
        if (parent.type === "buy") await db.update(items).set({ type: "make" }).where(eq(items.id, parent.id));
        const rev = get(row, mapping, "rev") ?? "A";
        let [bom] = await db.select().from(bomRevisions).where(and(eq(bomRevisions.orgId, actor.orgId), eq(bomRevisions.itemId, parent.id), eq(bomRevisions.rev, rev)));
        if (!bom) [bom] = await db.insert(bomRevisions).values({ orgId: actor.orgId, itemId: parent.id, rev, status: "active" }).returning();
        const [line] = await db.select().from(bomLines).where(and(eq(bomLines.bomRevisionId, bom.id), eq(bomLines.componentItemId, comp.id)));
        const scrapPct = toNumber(get(row, mapping, "scrapPct")) ?? 0;
        if (line) {
          await db.update(bomLines).set({ qty, scrapPct, updatedAt: new Date() }).where(eq(bomLines.id, line.id));
          res.updated++;
        } else {
          const count = await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, bom.id));
          await db.insert(bomLines).values({ orgId: actor.orgId, bomRevisionId: bom.id, componentItemId: comp.id, qty, scrapPct, position: (count.length + 1) * 10 });
          res.created++;
        }
      } else if (kind === "work_centers") {
        const code = get(row, mapping, "code");
        if (!code) {
          res.skipped++;
          continue;
        }
        const values = { name: get(row, mapping, "name") ?? code, hourlyRate: toNumber(get(row, mapping, "hourlyRate")) ?? 0, capacityHoursPerDay: toNumber(get(row, mapping, "capacityHoursPerDay")) ?? 8, updatedAt: new Date() };
        const [existing] = await db.select().from(workCenters).where(and(eq(workCenters.orgId, actor.orgId), eq(workCenters.code, code)));
        if (existing) {
          await db.update(workCenters).set(values).where(eq(workCenters.id, existing.id));
          res.updated++;
        } else {
          await db.insert(workCenters).values({ orgId: actor.orgId, code, ...values });
          res.created++;
        }
      } else if (kind === "stock") {
        const sku = get(row, mapping, "sku");
        const qty = toNumber(get(row, mapping, "qty"));
        if (!sku || !qty) {
          res.skipped++;
          continue;
        }
        const [item] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, sku)));
        if (!item) throw new Error(`${sku} not found; import items first`);
        const locCode = get(row, mapping, "location");
        let [loc] = locCode
          ? await db.select().from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.code, locCode)))
          : await db.select().from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.type, "stock")));
        if (!loc && locCode) [loc] = await db.insert(locations).values({ orgId: actor.orgId, code: locCode, name: locCode, type: "stock" }).returning();
        if (!loc) throw new Error("no stock location");
        await moveStock(db, {
          orgId: actor.orgId,
          userId: actor.userId,
          itemId: item.id,
          locationId: loc.id,
          qty,
          unitCost: toNumber(get(row, mapping, "unitCost")) ?? Number(item.standardCost) ?? 0,
          type: "receipt",
          lotNumber: get(row, mapping, "lot") ?? null,
          refType: "import",
          memo: "Opening count from import",
          glEvent: "inventory.opening",
        });
        res.created++;
      } else if (kind === "employees") {
        const name = get(row, mapping, "name");
        if (!name) {
          res.skipped++;
          continue;
        }
        const values = {
          badge: get(row, mapping, "badge") ?? null,
          hourlyRate: toNumber(get(row, mapping, "hourlyRate")) ?? 0,
          billRate: toNumber(get(row, mapping, "billRate")) ?? 0,
          skills: (get(row, mapping, "skills") ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean),
          updatedAt: new Date(),
        };
        const [existing] = await db.select().from(employees).where(and(eq(employees.orgId, actor.orgId), eq(employees.name, name)));
        if (existing) {
          await db.update(employees).set(values).where(eq(employees.id, existing.id));
          res.updated++;
        } else {
          await db.insert(employees).values({ orgId: actor.orgId, name, ...values });
          res.created++;
        }
      } else if (kind === "prices") {
        const sku = get(row, mapping, "sku");
        const unitPrice = toNumber(get(row, mapping, "unitPrice"));
        if (!sku || unitPrice === undefined) {
          res.skipped++;
          continue;
        }
        const [item] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, sku)));
        if (!item) throw new Error(`${sku} not found; import items first`);
        const who = get(row, mapping, "customer");
        let customerId: string | null = null;
        if (who) {
          const c = index.find(who);
          if (!c) throw new Error(`customer ${who} not found; import customers first`);
          customerId = c.id;
        }
        const minQty = toNumber(get(row, mapping, "minQty")) ?? 0;
        const [existing] = await db
          .select()
          .from(customerPrices)
          .where(and(eq(customerPrices.orgId, actor.orgId), eq(customerPrices.itemId, item.id), customerId ? eq(customerPrices.customerId, customerId) : isNull(customerPrices.customerId), eq(customerPrices.minQty, minQty)));
        const values = { unitPrice, validFrom: toDate(get(row, mapping, "validFrom")) ?? null, validTo: toDate(get(row, mapping, "validTo")) ?? null, updatedAt: new Date() };
        if (existing) {
          await db.update(customerPrices).set(values).where(eq(customerPrices.id, existing.id));
          res.updated++;
        } else {
          await db.insert(customerPrices).values({ orgId: actor.orgId, customerId, itemId: item.id, minQty, ...values });
          res.created++;
        }
      }
    } catch (e) {
      res.errors.push(`Row ${n}: ${e instanceof Error ? e.message : String(e)}`);
      if (res.errors.length > 50) break;
    }
  }
  return res;
}

export type OpenDoc = { party: string; number: string; date?: string; dueDate?: string; amount: number; reference?: string; rows: number[] };

/**
 * Open invoices and bills, one per document: report rows that carry the same
 * number are added up (Xero exports a line per invoice line), a row with only
 * a name on it is a group heading that names the party for the rows under it,
 * and "Total" rows are dropped.
 */
export function collectOpenDocuments(kind: "open_invoices" | "open_bills", mapping: Mapping, rows: Record<string, string>[]): { docs: OpenDoc[]; skipped: number } {
  const partyKey = kind === "open_invoices" ? "customer" : "vendor";
  const docs = new Map<string, OpenDoc>();
  let lastParty: string | undefined;
  let skipped = 0;
  rows.forEach((row, i) => {
    const filled = Object.values(row).filter((v) => v && v.trim());
    const party = get(row, mapping, partyKey);
    const number = get(row, mapping, "number");
    let amount = toNumber(get(row, mapping, "amount"));
    const qty = toNumber(get(row, mapping, "qty"));
    const unit = toNumber(get(row, mapping, "unitPrice"));
    if (amount === undefined && qty !== undefined && unit !== undefined) amount = qty * unit;
    if (filled.length === 1 && !number && amount === undefined) {
      lastParty = filled[0];
      return;
    }
    if (/^total\b/i.test(filled[0] ?? "") || /^total\b/i.test(party ?? "")) return;
    const who = party ?? lastParty;
    if (!who || !number || amount === undefined) {
      skipped++;
      return;
    }
    const key = `${normalizeName(who)}|${number}`;
    const doc = docs.get(key);
    if (doc) {
      doc.amount = round4(doc.amount + amount);
      doc.rows.push(i);
    } else {
      docs.set(key, { party: who, number, date: toDate(get(row, mapping, "date")), dueDate: toDate(get(row, mapping, "dueDate")), amount: round4(amount), reference: get(row, mapping, "reference"), rows: [i] });
    }
  });
  return { docs: [...docs.values()], skipped };
}

async function importOpenDocuments(db: DbOrTx, actor: Actor, kind: "open_invoices" | "open_bills", mapping: Mapping, rows: Record<string, string>[], asOf: string, from: string, res: ImportResult): Promise<ImportResult> {
  const { docs, skipped } = collectOpenDocuments(kind, mapping, rows);
  res.skipped += skipped;
  await ensureOpeningBalanceAccount(db, actor.orgId);
  const index = await PartyIndex.load(db, actor.orgId, kind === "open_invoices" ? "customer" : "vendor");
  let newParties = 0;
  for (const doc of docs) {
    try {
      if (doc.amount <= 0) {
        res.skipped++;
        continue;
      }
      if (kind === "open_invoices") {
        let customer = index.find(doc.party) as typeof customers.$inferSelect | null;
        if (!customer) {
          [customer] = await db.insert(customers).values({ orgId: actor.orgId, code: await nextNumber(db, actor.orgId, "customer"), name: doc.party }).returning();
          index.add(customer);
          newParties++;
        }
        const [existing] = await db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.orgId, actor.orgId), eq(invoices.number, doc.number)));
        if (existing) {
          res.skipped++;
          continue;
        }
        const issueDate = doc.date ?? asOf;
        const [inv] = await db
          .insert(invoices)
          .values({
            orgId: actor.orgId,
            number: doc.number,
            customerId: customer.id,
            status: "issued",
            issueDate,
            dueDate: doc.dueDate ?? addDays(issueDate, customer.termsDays),
            subtotal: doc.amount,
            total: doc.amount,
            termsDays: customer.termsDays,
            notes: doc.reference ? `Customer PO ${doc.reference}` : null,
            memo: `Open balance brought in ${from}`,
          })
          .returning();
        await db.insert(invoiceLines).values({ orgId: actor.orgId, invoiceId: inv.id, lineNo: 1, description: `Balance brought forward ${from}`, qty: 1, unitPrice: doc.amount, amount: doc.amount });
        await postEvent(db, { orgId: actor.orgId, event: "opening.receivable", amount: doc.amount, date: asOf, memo: `${doc.number} ${customer.name}: open balance ${from}`, sourceType: "invoice", sourceId: inv.id });
      } else {
        let vendor = index.find(doc.party) as typeof vendors.$inferSelect | null;
        if (!vendor) {
          [vendor] = await db.insert(vendors).values({ orgId: actor.orgId, code: await nextNumber(db, actor.orgId, "vendor"), name: doc.party }).returning();
          index.add(vendor);
          newParties++;
        }
        const [existing] = await db.select({ id: vendorBills.id }).from(vendorBills).where(and(eq(vendorBills.orgId, actor.orgId), eq(vendorBills.vendorId, vendor.id), eq(vendorBills.vendorRef, doc.number)));
        if (existing) {
          res.skipped++;
          continue;
        }
        const billDate = doc.date ?? asOf;
        const [bill] = await db
          .insert(vendorBills)
          .values({
            orgId: actor.orgId,
            number: await nextNumber(db, actor.orgId, "bill"),
            vendorId: vendor.id,
            vendorRef: doc.number,
            status: "approved",
            billDate,
            dueDate: doc.dueDate ?? addDays(billDate, vendor.termsDays),
            subtotal: doc.amount,
            total: doc.amount,
            expenseSubtype: "opening_balance",
            notes: `Open balance brought in ${from}`,
          })
          .returning();
        await db.insert(vendorBillLines).values({ orgId: actor.orgId, billId: bill.id, description: `Balance brought forward ${from}`, qty: 1, unitCost: doc.amount, amount: doc.amount });
        await postEvent(db, { orgId: actor.orgId, event: "opening.payable", amount: doc.amount, date: asOf, memo: `${doc.number} ${vendor.name}: open balance ${from}`, sourceType: "bill", sourceId: bill.id });
      }
      res.created++;
    } catch (e) {
      res.errors.push(`${doc.number}: ${e instanceof Error ? e.message : String(e)}`);
      if (res.errors.length > 50) break;
    }
  }
  if (newParties) res.notes.push(`${newParties} ${kind === "open_invoices" ? "customer" : "vendor"}${newParties === 1 ? "" : "s"} not on file yet ${newParties === 1 ? "was" : "were"} created with just a name.`);
  return res;
}

async function importTrialBalance(db: DbOrTx, actor: Actor, mapping: Mapping, rows: Record<string, string>[], asOf: string, from: string, opts: ImportOptions, res: ImportResult): Promise<ImportResult> {
  const plan = await planTrialBalance(db, actor.orgId, mapping, rows, { targets: opts.targets });
  const obe = await ensureOpeningBalanceAccount(db, actor.orgId);
  const lines: { accountId: string; debit: number; credit: number; memo?: string }[] = [];
  let created = 0;
  for (const l of plan.lines) {
    if (l.target.kind === "skip") {
      res.skipped++;
      continue;
    }
    let accountId: string;
    if (l.target.kind === "new") {
      const [a] = await db.insert(accounts).values({ orgId: actor.orgId, code: l.target.code, name: l.target.name, type: l.target.type, subtype: l.target.subtype }).returning();
      accountId = a.id;
      created++;
    } else accountId = l.target.id;
    lines.push({ accountId, debit: l.debit, credit: l.credit, memo: l.account });
  }
  if (!lines.length) throw new Error("Nothing to post: every line is skipped or empty.");
  if (plan.difference !== 0) lines.push({ accountId: obe.id, debit: plan.difference < 0 ? -plan.difference : 0, credit: plan.difference > 0 ? plan.difference : 0, memo: "Difference to Opening Balance Equity" });
  // Net every account to one line so the entry reads like the trial balance it came from.
  const net = new Map<string, { accountId: string; debit: number; credit: number; memo?: string }>();
  for (const l of lines) {
    const n = net.get(l.accountId) ?? { accountId: l.accountId, debit: 0, credit: 0, memo: l.memo };
    n.debit = round4(n.debit + l.debit);
    n.credit = round4(n.credit + l.credit);
    net.set(l.accountId, n);
  }
  await postJournal(db, { orgId: actor.orgId, date: asOf, memo: `Opening balances ${from}`, lines: [...net.values()] });
  res.created = lines.length - (plan.difference !== 0 ? 1 : 0);
  if (created) res.notes.push(`${created} account${created === 1 ? "" : "s"} added to the chart.`);
  if (plan.difference !== 0) res.notes.push(`The lines did not balance by ${Math.abs(plan.difference).toFixed(2)}; the difference went to Opening Balance Equity.`);
  if (plan.skippedAr || plan.skippedAp) res.notes.push("Receivables and payables were skipped because the open invoices and bills already post them.");
  res.notes.push(`Posted as one journal entry dated ${asOf}.`);
  return res;
}
