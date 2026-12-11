/**
 * Import mapping: which spreadsheet is this, and which column is which field.
 * Known exports (QuickBooks, Xero, Sage 100) are recognised from their headers
 * and mapped outright; anything else is mapped from the header names, and a
 * language model refines that when ANTHROPIC_API_KEY is set.
 */

export type EntityKind = "customers" | "vendors" | "items" | "bom" | "work_centers" | "stock" | "employees" | "prices" | "open_invoices" | "open_bills" | "trial_balance";

export type FieldDef = { key: string; label: string; required?: boolean; aliases: string[] };

export const ENTITIES: Record<EntityKind, { label: string; fields: FieldDef[]; hint: string; after?: string }> = {
  customers: {
    label: "Customers",
    hint: "One row per customer. Code is optional; we number them if missing. A whole address in one column is split into street, city, state and postal code.",
    fields: [
      { key: "code", label: "Code", aliases: ["code", "customer code", "cust no", "customer no", "customer number", "customerno", "id", "account", "account number", "accountnumber", "account no"] },
      { key: "name", label: "Name", required: true, aliases: ["name", "customer", "customer name", "customername", "company", "company name", "client", "contact name", "contactname", "display name", "customer full name"] },
      { key: "contactName", label: "Contact", aliases: ["contact", "attention", "first name", "full name", "po attention to", "primary contact"] },
      { key: "email", label: "Email", aliases: ["email", "e-mail", "e mail", "contact email", "main email", "email address", "emailaddress", "e-mail address"] },
      { key: "phone", label: "Phone", aliases: ["phone", "telephone", "tel", "phone number", "phone numbers", "main phone", "telephoneno", "telephone no", "work phone"] },
      { key: "termsDays", label: "Terms (days)", aliases: ["terms", "net", "payment terms", "terms days", "terms code", "termscode", "due date sales day"] },
      { key: "creditLimit", label: "Credit limit", aliases: ["credit limit", "creditlimit"] },
      { key: "taxId", label: "Tax ID / exemption", aliases: ["tax id", "tax number", "taxnumber", "resale number", "exemption", "tax exempt no"] },
      { key: "website", label: "Website", aliases: ["website", "web", "url"] },
      { key: "address", label: "Address (one column)", aliases: ["billing address", "bill to", "address", "full address", "street address"] },
      { key: "line1", label: "Street", aliases: ["street", "address 1", "address1", "line1", "address line 1", "addressline1", "po address line 1", "poaddressline1", "bill to 2", "billing street"] },
      { key: "line2", label: "Street 2", aliases: ["address 2", "address2", "line2", "address line 2", "addressline2", "po address line 2", "poaddressline2", "suite"] },
      { key: "city", label: "City", aliases: ["city", "town", "po city", "pocity", "billing city"] },
      { key: "state", label: "State", aliases: ["state", "province", "st", "region", "po region", "poregion", "billing state"] },
      { key: "postalCode", label: "Postal code", aliases: ["zip", "zip code", "zipcode", "postal", "postal code", "postcode", "po postal code", "popostalcode", "billing zip"] },
      { key: "country", label: "Country", aliases: ["country", "po country", "pocountry"] },
      { key: "notes", label: "Notes", aliases: ["notes", "comments", "memo", "note"] },
    ],
  },
  vendors: {
    label: "Vendors",
    hint: "One row per supplier.",
    fields: [
      { key: "code", label: "Code", aliases: ["code", "vendor code", "vendor no", "vendorno", "vendor number", "supplier code", "supplier no", "id", "account number", "accountnumber", "account no", "account #"] },
      { key: "name", label: "Name", required: true, aliases: ["name", "vendor", "vendor name", "vendorname", "supplier", "supplier name", "company", "company name", "contact name", "contactname", "display name"] },
      { key: "contactName", label: "Contact", aliases: ["contact", "attention", "first name", "full name", "primary contact"] },
      { key: "email", label: "Email", aliases: ["email", "e-mail", "e mail", "main email", "email address", "emailaddress", "e-mail address"] },
      { key: "phone", label: "Phone", aliases: ["phone", "telephone", "tel", "phone number", "phone numbers", "main phone", "telephoneno", "telephone no"] },
      { key: "termsDays", label: "Terms (days)", aliases: ["terms", "net", "payment terms", "terms code", "termscode", "due date bill day"] },
      { key: "leadTimeDays", label: "Lead time (days)", aliases: ["lead time", "leadtime", "lead", "lt days", "lead time days"] },
      { key: "taxId", label: "Tax ID", aliases: ["tax id", "tax number", "taxnumber", "ein", "tin"] },
      { key: "is1099", label: "1099 vendor", aliases: ["1099", "eligible for 1099", "form 1099", "form1099", "track payments for 1099"] },
      { key: "website", label: "Website", aliases: ["website", "web", "url"] },
      { key: "address", label: "Address (one column)", aliases: ["address", "full address", "street address", "remit to"] },
      { key: "line1", label: "Street", aliases: ["street", "address 1", "address1", "line1", "address line 1", "addressline1", "po address line 1", "poaddressline1"] },
      { key: "line2", label: "Street 2", aliases: ["address 2", "address2", "line2", "address line 2", "addressline2", "po address line 2", "poaddressline2"] },
      { key: "city", label: "City", aliases: ["city", "town", "po city", "pocity"] },
      { key: "state", label: "State", aliases: ["state", "province", "st", "region", "po region", "poregion"] },
      { key: "postalCode", label: "Postal code", aliases: ["zip", "zip code", "zipcode", "postal code", "postcode", "po postal code", "popostalcode"] },
      { key: "country", label: "Country", aliases: ["country", "po country", "pocountry"] },
      { key: "notes", label: "Notes", aliases: ["notes", "comments", "memo", "note"] },
    ],
  },
  items: {
    label: "Items / products",
    hint: "One row per product, part, service or assembly. Type make/buy is inferred from words like 'assembly' or 'kit' when there is no type column.",
    fields: [
      { key: "sku", label: "SKU / part number", required: true, aliases: ["sku", "part", "part number", "part no", "part #", "pn", "item", "item number", "item no", "item code", "itemcode", "number", "p/n", "product/service name", "product service name", "product", "code"] },
      { key: "name", label: "Name", required: true, aliases: ["name", "description", "desc", "item name", "itemname", "part name", "title", "sales description", "salesdescription", "item code desc", "itemcodedesc", "product name"] },
      { key: "type", label: "Type (make/buy/service)", aliases: ["type", "make/buy", "make or buy", "source", "procurement", "procurement type", "procurementtype", "item type", "product type", "producttype"] },
      { key: "uom", label: "Unit", aliases: ["uom", "unit", "units", "u/m", "unit of measure", "sales unit of measure", "salesunitofmeasure", "standard unit of measure"] },
      { key: "purchaseUom", label: "Bought by (bar, spool, box)", aliases: ["purchase unit", "purchase uom", "purchase unit of measure", "purchaseunitofmeasure", "buy unit", "bought by", "order unit", "purchasing unit"] },
      { key: "purchaseFactor", label: "Stock units in one of those", aliases: ["purchase factor", "purchase conversion", "purchase um conv fctr", "purchaseumconvfctr", "units per purchase unit", "conversion factor", "pack size", "pack qty"] },
      { key: "standardCost", label: "Cost", aliases: ["cost", "unit cost", "std cost", "standard cost", "price paid", "purchase price", "purchase cost", "last cost", "purchases unit price", "purchasesunitprice", "standard unit cost", "standardunitcost", "average cost", "avg cost"] },
      { key: "salesPrice", label: "Sales price", aliases: ["price", "sell price", "sales price", "list price", "unit price", "sales unit price", "salesunitprice", "standard unit price", "standardunitprice", "retail price"] },
      { key: "reorderPoint", label: "Reorder point", aliases: ["reorder point", "min", "minimum", "min qty", "reorder", "reorder pt", "reorder pt (min)", "reorder point qty", "reorderpointqty"] },
      { key: "reorderQty", label: "Reorder qty", aliases: ["reorder qty", "order qty", "eoq", "max", "lot size", "economic order qty"] },
      { key: "leadTimeDays", label: "Lead time (days)", aliases: ["lead time", "leadtime", "lt", "lead time days"] },
      { key: "batchSize", label: "Batch size (made parts)", aliases: ["batch size", "batch", "batch qty", "run size", "run qty", "run quantity", "standard run", "production qty"] },
      { key: "vendor", label: "Preferred vendor", aliases: ["vendor", "supplier", "preferred vendor", "source vendor", "primary vendor", "primary vendor no", "primaryvendorno", "preferred supplier"] },
      { key: "drawingNumber", label: "Drawing", aliases: ["drawing", "drawing number", "dwg", "dwg no"] },
      { key: "revision", label: "Revision", aliases: ["rev", "revision"] },
      { key: "barcode", label: "Barcode / UPC", aliases: ["barcode", "upc", "ean", "mpn", "gtin"] },
      { key: "category", label: "Category", aliases: ["category", "group", "product line", "class", "product category"] },
      { key: "onHand", label: "On hand (opening stock)", aliases: ["on hand", "qty on hand", "quantity on hand", "stock", "quantity", "qty", "inventory", "oh", "total quantity on hand", "totalquantityonhand", "stock on hand"] },
    ],
  },
  bom: {
    label: "Bills of materials",
    hint: "One row per component line: parent part, component part, quantity per.",
    fields: [
      { key: "parentSku", label: "Parent SKU", required: true, aliases: ["parent", "parent sku", "parent part", "assembly", "assy", "top level", "parent item", "kit", "bill number", "bill no", "finished good"] },
      { key: "componentSku", label: "Component SKU", required: true, aliases: ["component", "component sku", "child", "child part", "part", "part number", "item", "item code", "material", "sub", "component item"] },
      { key: "qty", label: "Qty per", required: true, aliases: ["qty", "quantity", "qty per", "quantity per", "per", "usage", "qpa", "quantity per bill"] },
      { key: "scrapPct", label: "Scrap %", aliases: ["scrap", "scrap %", "scrap pct", "yield loss", "scrap percent"] },
      { key: "rev", label: "BOM rev", aliases: ["rev", "revision", "bom rev"] },
    ],
  },
  work_centers: {
    label: "Work centers / machines",
    hint: "One row per machine or cell with an hourly rate.",
    fields: [
      { key: "code", label: "Code", required: true, aliases: ["code", "wc", "work center", "workcenter", "machine", "cell", "id"] },
      { key: "name", label: "Name", aliases: ["name", "description", "machine name"] },
      { key: "hourlyRate", label: "$ / hour", aliases: ["rate", "hourly rate", "cost per hour", "$/hr", "shop rate"] },
      { key: "capacityHoursPerDay", label: "Hours / day", aliases: ["capacity", "hours per day", "hrs/day", "daily hours"] },
    ],
  },
  stock: {
    label: "Opening stock counts",
    hint: "One row per part (and location): what is on the shelf right now and what it cost.",
    fields: [
      { key: "sku", label: "SKU", required: true, aliases: ["sku", "part", "part number", "item", "item code", "pn"] },
      { key: "qty", label: "Quantity", required: true, aliases: ["qty", "quantity", "on hand", "count", "stock", "quantity on hand"] },
      { key: "unitCost", label: "Unit cost", aliases: ["cost", "unit cost", "value", "avg cost", "average cost"] },
      { key: "location", label: "Location", aliases: ["location", "bin", "rack", "shelf", "loc", "warehouse"] },
      { key: "lot", label: "Lot", aliases: ["lot", "lot number", "heat", "batch"] },
    ],
  },
  employees: {
    label: "Employees",
    hint: "People who clock time on the floor or log hours on projects.",
    fields: [
      { key: "name", label: "Name", required: true, aliases: ["name", "employee", "employee name", "full name"] },
      { key: "badge", label: "Badge", aliases: ["badge", "code", "initials", "id", "employee id", "employee no"] },
      { key: "hourlyRate", label: "$ / hour", aliases: ["rate", "hourly rate", "wage", "pay rate", "loaded rate", "cost rate"] },
      { key: "billRate", label: "Bill rate", aliases: ["bill rate", "billing rate", "charge rate", "billable rate"] },
      { key: "skills", label: "Skills", aliases: ["skills", "certifications", "training", "can run"] },
    ],
  },
  prices: {
    label: "Price lists",
    hint: "One row per price: the product, the customer it is for (blank = everyone), the quantity it starts at and the price.",
    fields: [
      { key: "sku", label: "SKU", required: true, aliases: ["sku", "part", "part number", "item", "item code", "product", "pn"] },
      { key: "customer", label: "Customer (blank = all)", aliases: ["customer", "customer code", "customer name", "customer no", "customerno", "account", "price level", "client"] },
      { key: "minQty", label: "From quantity", aliases: ["min qty", "from qty", "qty", "quantity", "break", "minimum quantity", "from"] },
      { key: "unitPrice", label: "Unit price", required: true, aliases: ["price", "unit price", "sell price", "sales price", "net price", "contract price", "rate"] },
      { key: "validFrom", label: "Valid from", aliases: ["valid from", "from date", "start", "start date", "effective"] },
      { key: "validTo", label: "Valid to", aliases: ["valid to", "to date", "end", "end date", "expires"] },
    ],
  },
  open_invoices: {
    label: "Open customer invoices",
    hint: "What customers still owe you on the day you switch: one row per invoice (or per invoice line; lines with the same number are added up). Each becomes an issued invoice with its open balance, posted against Opening Balance Equity.",
    after: "/invoices",
    fields: [
      { key: "customer", label: "Customer", required: true, aliases: ["customer", "customer name", "customer no", "customerno", "contact", "contact name", "contactname", "name", "client", "account"] },
      { key: "number", label: "Invoice number", required: true, aliases: ["invoice number", "invoice no", "invoiceno", "invoice #", "num", "number", "no.", "ref", "document", "doc no", "transaction number"] },
      { key: "date", label: "Invoice date", aliases: ["date", "invoice date", "invoicedate", "issued", "txn date", "transaction date"] },
      { key: "dueDate", label: "Due date", aliases: ["due date", "duedate", "due", "invoice due date", "invoiceduedate"] },
      { key: "amount", label: "Open amount", aliases: ["open balance", "balance", "amount due", "due", "outstanding", "amount open", "open amount", "total", "amount", "balance due", "unpaid"] },
      { key: "reference", label: "Customer PO / reference", aliases: ["reference", "po", "po number", "customer po", "memo", "description"] },
      { key: "qty", label: "Line quantity", aliases: ["quantity", "qty"] },
      { key: "unitPrice", label: "Line unit amount", aliases: ["unit amount", "unitamount", "unit price", "rate"] },
    ],
  },
  open_bills: {
    label: "Open vendor bills",
    hint: "What you still owe suppliers on the day you switch: one row per bill. Each becomes an approved bill with its open balance, posted against Opening Balance Equity.",
    after: "/bills",
    fields: [
      { key: "vendor", label: "Vendor", required: true, aliases: ["vendor", "vendor name", "vendor no", "vendorno", "supplier", "contact", "contact name", "contactname", "name", "payee"] },
      { key: "number", label: "Bill / invoice number", required: true, aliases: ["invoice number", "invoice no", "invoiceno", "bill number", "bill no", "num", "number", "no.", "ref", "reference", "vendor ref", "document"] },
      { key: "date", label: "Bill date", aliases: ["date", "bill date", "invoice date", "invoicedate", "txn date", "transaction date"] },
      { key: "dueDate", label: "Due date", aliases: ["due date", "duedate", "due", "invoice due date", "invoiceduedate"] },
      { key: "amount", label: "Open amount", aliases: ["open balance", "balance", "amount due", "due", "outstanding", "open amount", "total", "amount", "balance due", "unpaid"] },
      { key: "qty", label: "Line quantity", aliases: ["quantity", "qty"] },
      { key: "unitPrice", label: "Line unit amount", aliases: ["unit amount", "unitamount", "unit cost", "rate"] },
    ],
  },
  trial_balance: {
    label: "Trial balance (opening balances)",
    hint: "Your old system's trial balance on the day you switch. Each line is matched to an account here (or a new one is made); the whole thing posts as one journal entry, with any difference to Opening Balance Equity. Receivables and payables are skipped when you import the open invoices and bills themselves.",
    after: "/books",
    fields: [
      { key: "account", label: "Account name", required: true, aliases: ["account", "account name", "accountname", "account desc", "accountdesc", "account description", "name", "description", "column 1", "gl account"] },
      { key: "code", label: "Account number", aliases: ["account number", "accountnumber", "account no", "accountno", "number", "code", "acct", "acct no", "gl code"] },
      { key: "debit", label: "Debit", aliases: ["debit", "debits", "debit amount", "debitamount", "dr", "ytd debit"] },
      { key: "credit", label: "Credit", aliases: ["credit", "credits", "credit amount", "creditamount", "cr", "ytd credit"] },
      { key: "balance", label: "Balance (signed)", aliases: ["balance", "ending balance", "endingbalance", "net", "total", "amount", "closing balance"] },
    ],
  },
};

export type Mapping = Record<string, string | null>; // field key -> source header ("A + B" joins two columns)

/** The header separator that joins two columns into one field (QuickBooks Desktop's "Bill to 2 + Bill to 3"). */
export const JOIN = " + ";

export function normalize(h: string) {
  return h
    .toLowerCase()
    .replace(/[_\-./#]+/g, " ")
    .replace(/[^a-z0-9% ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function score(header: string, field: FieldDef): number {
  const h = normalize(header);
  if (!h) return 0;
  let best = 0;
  for (const a of field.aliases) {
    const n = normalize(a);
    if (h === n) return 1;
    if (h.startsWith(n) || h.endsWith(n)) best = Math.max(best, 0.8);
    else if (h.includes(n) && n.length >= 3) best = Math.max(best, 0.6);
  }
  return best;
}

/** Best-effort column mapping from headers alone. */
export function heuristicMapping(kind: EntityKind, headers: string[]): Mapping {
  const def = ENTITIES[kind];
  const used = new Set<string>();
  const mapping: Mapping = {};
  // Greedy by score so "part number" beats "number".
  const candidates: { field: string; header: string; s: number }[] = [];
  for (const f of def.fields) for (const h of headers) candidates.push({ field: f.key, header: h, s: score(h, f) });
  candidates.sort((a, b) => b.s - a.s);
  for (const c of candidates) {
    if (c.s < 0.6) break;
    if (mapping[c.field] !== undefined || used.has(c.header)) continue;
    mapping[c.field] = c.header;
    used.add(c.header);
  }
  for (const f of def.fields) if (mapping[f.key] === undefined) mapping[f.key] = null;
  return mapping;
}

/**
 * The exports we recognise outright. `all` headers must be present, `any` at least
 * one; `title` is matched against the text above the header row. `map` names the
 * exact columns, so nothing is guessed.
 */
export type Source = { system: string; kind: EntityKind; label: string; all?: string[]; any?: string[]; none?: string[]; title?: RegExp; map: Record<string, string>; note?: string };

const SOURCES: Source[] = [
  // QuickBooks Online
  { system: "QuickBooks Online", kind: "customers", label: "customer list", all: ["customer", "billing address"], map: { name: "customer", contactName: "full name", email: "email", phone: "phone numbers", address: "billing address" } },
  { system: "QuickBooks Online", kind: "vendors", label: "vendor list", all: ["vendor", "address"], any: ["phone numbers", "full name"], none: ["open balance"], map: { name: "vendor", contactName: "full name", email: "email", phone: "phone numbers", address: "address", code: "account #" } },
  { system: "QuickBooks Online", kind: "items", label: "products and services", all: ["product service name"], map: { sku: "sku", name: "product service name", type: "type", salesPrice: "sales price", standardCost: "purchase cost", onHand: "quantity on hand", reorderPoint: "reorder point" }, note: "Products with no SKU use their name as the SKU." },
  { system: "QuickBooks Online", kind: "open_invoices", label: "open invoices report", all: ["transaction type", "customer", "open balance"], map: { customer: "customer", number: "num", date: "date", dueDate: "due date", amount: "open balance" } },
  { system: "QuickBooks Online", kind: "open_bills", label: "unpaid bills report", all: ["transaction type", "vendor", "open balance"], map: { vendor: "vendor", number: "num", date: "date", dueDate: "due date", amount: "open balance" } },
  { system: "QuickBooks Online", kind: "trial_balance", label: "trial balance", all: ["debit", "credit"], title: /trial balance/i, map: { account: "column 1", debit: "debit", credit: "credit" } },
  // QuickBooks Desktop
  { system: "QuickBooks Desktop", kind: "customers", label: "customer list", all: ["customer", "bill to 1"], map: { name: "customer", contactName: "first name" + JOIN + "last name", email: "main email", phone: "main phone", address: "bill to 2" + JOIN + "bill to 3" + JOIN + "bill to 4", termsDays: "terms", creditLimit: "credit limit" } },
  { system: "QuickBooks Desktop", kind: "vendors", label: "vendor list", all: ["vendor", "address 1"], any: ["main phone", "balance total", "eligible for 1099"], map: { name: "vendor", email: "main email", phone: "main phone", address: "address 2" + JOIN + "address 3" + JOIN + "address 4", termsDays: "terms", code: "account no", is1099: "eligible for 1099" } },
  { system: "QuickBooks Desktop", kind: "items", label: "item list", all: ["item", "quantity on hand"], any: ["reorder pt min", "preferred vendor", "mpn"], map: { sku: "item", name: "description", type: "type", standardCost: "cost", salesPrice: "price", onHand: "quantity on hand", reorderPoint: "reorder pt min", vendor: "preferred vendor", barcode: "mpn" } },
  { system: "QuickBooks Desktop", kind: "open_invoices", label: "open invoices report", all: ["type", "num", "name", "open balance"], none: ["vendor"], title: /open invoices|a\/r aging/i, map: { customer: "name", number: "num", date: "date", dueDate: "due date", amount: "open balance", reference: "p o" } },
  { system: "QuickBooks Desktop", kind: "open_bills", label: "unpaid bills report", all: ["type", "num", "name", "open balance"], title: /unpaid bills|a\/p aging/i, map: { vendor: "name", number: "num", date: "date", dueDate: "due date", amount: "open balance" } },
  // Xero
  { system: "Xero", kind: "customers", label: "contacts export", all: ["contactname", "poaddressline1"], map: { name: "contactname", code: "accountnumber", email: "emailaddress", contactName: "firstname" + JOIN + "lastname", phone: "phonenumber", line1: "poaddressline1", line2: "poaddressline2", city: "pocity", state: "poregion", postalCode: "popostalcode", country: "pocountry", taxId: "taxnumber", website: "website", termsDays: "duedatesalesday" }, note: "Xero keeps customers and suppliers in one list. Change the kind to Vendors to load the same file as suppliers." },
  { system: "Xero", kind: "items", label: "items export", all: ["itemcode"], any: ["salesunitprice", "purchasesunitprice"], map: { sku: "itemcode", name: "itemname", standardCost: "purchasesunitprice", salesPrice: "salesunitprice" } },
  { system: "Xero", kind: "open_invoices", label: "aged receivables report", all: ["contact", "invoice number"], any: ["due", "total"], title: /receivable/i, map: { customer: "contact", number: "invoice number", reference: "reference", date: "invoice date", dueDate: "due date", amount: "due" } },
  { system: "Xero", kind: "open_bills", label: "aged payables report", all: ["contact", "invoice number"], any: ["due", "total"], title: /payable/i, map: { vendor: "contact", number: "invoice number", date: "invoice date", dueDate: "due date", amount: "due" } },
  { system: "Xero", kind: "open_invoices", label: "sales invoices export", all: ["contactname", "invoicenumber", "invoicedate", "duedate", "quantity", "unitamount"], map: { customer: "contactname", number: "invoicenumber", reference: "reference", date: "invoicedate", dueDate: "duedate", qty: "quantity", unitPrice: "unitamount" }, note: "Each row is an invoice line; lines with the same number are added up. Only invoices still unpaid in Xero belong here." },
  { system: "Xero", kind: "trial_balance", label: "trial balance", all: ["account", "debit", "credit"], any: ["ytd debit", "ytd credit"], map: { account: "account", debit: "debit", credit: "credit" } },
  { system: "Xero", kind: "trial_balance", label: "trial balance", all: ["account", "debit", "credit"], title: /trial balance/i, map: { account: "account", debit: "debit", credit: "credit" } },
  // Sage 100
  { system: "Sage 100", kind: "customers", label: "customer export", any: ["customerno", "customer no"], none: ["invoiceno", "invoice no"], map: { code: "customerno", name: "customername", line1: "addressline1", line2: "addressline2", city: "city", state: "state", postalCode: "zipcode", phone: "telephoneno", email: "emailaddress", termsDays: "termscode", creditLimit: "creditlimit", taxId: "taxexemptno" } },
  { system: "Sage 100", kind: "vendors", label: "vendor export", any: ["vendorno", "vendor no"], none: ["invoiceno", "invoice no"], map: { code: "vendorno", name: "vendorname", line1: "addressline1", line2: "addressline2", city: "city", state: "state", postalCode: "zipcode", phone: "telephoneno", email: "emailaddress", termsDays: "termscode", taxId: "taxidnumber", is1099: "form1099" } },
  { system: "Sage 100", kind: "items", label: "item export", all: ["itemcode"], any: ["itemcodedesc", "producttype", "standardunitcost"], map: { sku: "itemcode", name: "itemcodedesc", type: "procurementtype", uom: "salesunitofmeasure", purchaseUom: "purchaseunitofmeasure", purchaseFactor: "purchaseumconvfctr", standardCost: "standardunitcost", salesPrice: "standardunitprice", reorderPoint: "reorderpointqty", vendor: "primaryvendorno", onHand: "totalquantityonhand" } },
  { system: "Sage 100", kind: "open_invoices", label: "open invoice export", all: ["customerno", "invoiceno"], map: { customer: "customerno", number: "invoiceno", date: "invoicedate", dueDate: "invoiceduedate", amount: "balance", reference: "customerpono" } },
  { system: "Sage 100", kind: "open_bills", label: "open invoice export", all: ["vendorno", "invoiceno"], map: { vendor: "vendorno", number: "invoiceno", date: "invoicedate", dueDate: "invoiceduedate", amount: "balance" } },
  { system: "Sage 100", kind: "trial_balance", label: "trial balance", any: ["accountno", "account no", "account number"], map: { code: "accountno", account: "accountdesc", debit: "debitamount", credit: "creditamount", balance: "endingbalance" } },
];

export type Detected = { system: string; kind: EntityKind; label: string; mapping: Mapping; note?: string };

/** The header, as written in the file, for a normalized name; "a + b" for a joined pair. */
function headerFor(headers: string[], norm: Map<string, string>, wanted: string): string | null {
  if (wanted.includes(JOIN)) {
    const parts = wanted.split(JOIN).map((p) => norm.get(p));
    return parts.every(Boolean) ? parts.join(JOIN) : null;
  }
  return norm.get(wanted) ?? null;
}

/** Is this one of the exports we know? Returns the exact mapping when it is. */
export function detectSource(headers: string[], preamble = ""): Detected | null {
  const norm = new Map<string, string>();
  for (const h of headers) norm.set(normalize(h), h);
  // Sage 100 and others sometimes space their names: "Customer No" and "CustomerNo" are the same column.
  for (const h of headers) norm.set(normalize(h).replace(/ /g, ""), h);
  const has = (n: string) => norm.has(n) || norm.has(n.replace(/ /g, ""));
  for (const s of SOURCES) {
    if (s.all && !s.all.every(has)) continue;
    if (s.any && !s.any.some(has)) continue;
    if (s.none && s.none.some(has)) continue;
    if (s.title && !s.title.test(preamble)) continue;
    const mapping: Mapping = {};
    for (const f of ENTITIES[s.kind].fields) {
      const wanted = s.map[f.key];
      mapping[f.key] = wanted ? headerFor(headers, norm, wanted) ?? headerFor(headers, norm, wanted.replace(/ /g, "")) : null;
    }
    return { system: s.system, kind: s.kind, label: s.label, mapping, note: s.note };
  }
  return null;
}

/** Guess what kind of sheet this is from its headers (and a few values). */
export function guessEntity(headers: string[], rows: Record<string, string>[], preamble = ""): EntityKind {
  const known = detectSource(headers, preamble);
  if (known) return known.kind;
  const kinds = Object.keys(ENTITIES) as EntityKind[];
  let best: EntityKind = "items";
  let bestScore = -1;
  const h = headers.map(normalize);
  for (const k of kinds) {
    const m = heuristicMapping(k, headers);
    const def = ENTITIES[k];
    let s = 0;
    for (const f of def.fields) if (m[f.key]) s += f.required ? 3 : 1;
    const req = def.fields.filter((f) => f.required);
    if (!req.every((f) => m[f.key])) s -= 5;
    // BOM sheets have two part-like columns; stock sheets have qty + sku and little else.
    if (k === "bom" && m.parentSku && m.componentSku && m.parentSku !== m.componentSku) s += 4;
    if (k === "customers" && h.some((x) => /customer|client/.test(x))) s += 2;
    if (k === "vendors" && h.some((x) => /vendor|supplier/.test(x))) s += 3;
    if (k === "employees" && h.some((x) => /employee|badge|wage/.test(x))) s += 3;
    if (k === "work_centers" && h.some((x) => /work ?center|machine|cell/.test(x))) s += 3;
    if (k === "stock" && h.some((x) => /on hand|count|bin/.test(x)) && !h.some((x) => /description|name/.test(x))) s += 3;
    if (k === "prices" && h.some((x) => /price/.test(x)) && h.some((x) => /customer|break|from qty|min qty|level/.test(x))) s += 4;
    if (k === "open_invoices" && h.some((x) => /invoice/.test(x)) && h.some((x) => /customer|contact|client/.test(x)) && h.some((x) => /balance|due|open|amount|total/.test(x))) s += 5;
    if (k === "open_bills" && h.some((x) => /bill|invoice/.test(x)) && h.some((x) => /vendor|supplier|payee/.test(x)) && h.some((x) => /balance|due|open|amount|total/.test(x))) s += 6;
    if (k === "trial_balance" && h.some((x) => /debit/.test(x)) && h.some((x) => /credit/.test(x))) s += 6;
    if (k === "trial_balance" && /trial balance/i.test(preamble)) s += 4;
    if (k === "items" && h.some((x) => /debit|credit|invoice|due date/.test(x))) s -= 6;
    if (s > bestScore) {
      bestScore = s;
      best = k;
    }
  }
  void rows;
  return best;
}

export function inferItemType(row: Record<string, string>, name: string, typeValue?: string): "make" | "buy" | "phantom" | "service" {
  const t = (typeValue ?? "").toLowerCase();
  if (t.startsWith("m") || t.includes("manuf") || t.includes("assem") || t === "kit" || t.includes("finished") || t === "inventory assembly") return "make";
  if (t.startsWith("b") || t.includes("purch") || t.includes("inventory") || t.includes("raw") || t.includes("non-inventory") || t.includes("noninventory")) return "buy";
  if (t.includes("phantom")) return "phantom";
  if (t.includes("serv") || t.includes("labor") || t.includes("labour") || t.includes("fee")) return "service";
  const n = name.toLowerCase();
  if (/\b(assy|assembly|kit|weldment|fabricated|machined)\b/.test(n)) return "make";
  void row;
  return "buy";
}

/** Where to look after an import of this kind. */
export function seeRecordsHref(kind: EntityKind): string {
  switch (kind) {
    case "customers":
      return "/customers";
    case "vendors":
      return "/vendors";
    case "employees":
      return "/people";
    case "work_centers":
      return "/items/work-centers";
    case "stock":
      return "/inventory";
    case "open_invoices":
      return "/invoices";
    case "open_bills":
      return "/bills";
    case "trial_balance":
      return "/books";
    default:
      return "/items";
  }
}
