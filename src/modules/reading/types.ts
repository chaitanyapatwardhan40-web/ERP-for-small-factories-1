import { nullable } from "@/lib/ai";

/**
 * What a document says, read either by the language model or from the PDF's
 * own text. The same shape for a vendor's bill and a customer's purchase
 * order; `partyName` is whoever sent it.
 */
export type ReadLine = {
  partNo: string | null;
  description: string;
  qty: number | null;
  unitPrice: number | null;
  amount: number | null;
  neededBy: string | null;
};

export type ReadDoc = {
  partyName: string | null;
  partyEmail: string | null;
  partyAddress: string | null;
  /** The vendor's invoice number, or the customer's PO number. */
  number: string | null;
  date: string | null;
  dueDate: string | null;
  neededBy: string | null;
  /** On a bill: our purchase order number, when the vendor quotes it. */
  poNumber: string | null;
  terms: string | null;
  currency: string | null;
  shipTo: string | null;
  notes: string | null;
  lines: ReadLine[];
  subtotal: number | null;
  tax: number | null;
  freight: number | null;
  total: number | null;
  /** Fields the reader could not read with confidence: "number", "date", "lines.2.qty"… */
  unsure: string[];
};

/** A PO with lines received (or, for services, ordered) and not billed yet, for the bill's page to match against. */
export type BillPoLine = { id: string; lineNo: number; code: string | null; part: string | null; description: string; open: number; unitCost: number; item: boolean };
export type BillPo = { id: string; number: string; vendorId: string; orderDate: string; lines: BillPoLine[] };

export const EMPTY_DOC: ReadDoc = {
  partyName: null,
  partyEmail: null,
  partyAddress: null,
  number: null,
  date: null,
  dueDate: null,
  neededBy: null,
  poNumber: null,
  terms: null,
  currency: null,
  shipTo: null,
  notes: null,
  lines: [],
  subtotal: null,
  tax: null,
  freight: null,
  total: null,
  unsure: [],
};

/** The JSON schema the model answers in (structured outputs: every field present, null when absent). */
export const READ_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["partyName", "partyEmail", "partyAddress", "number", "date", "dueDate", "neededBy", "poNumber", "terms", "currency", "shipTo", "notes", "lines", "subtotal", "tax", "freight", "total", "unsure"],
  properties: {
    partyName: nullable("string"),
    partyEmail: nullable("string"),
    partyAddress: nullable("string"),
    number: nullable("string"),
    date: nullable("string"),
    dueDate: nullable("string"),
    neededBy: nullable("string"),
    poNumber: nullable("string"),
    terms: nullable("string"),
    currency: nullable("string"),
    shipTo: nullable("string"),
    notes: nullable("string"),
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["partNo", "description", "qty", "unitPrice", "amount", "neededBy"],
        properties: {
          partNo: nullable("string"),
          description: { type: "string" },
          qty: nullable("number"),
          unitPrice: nullable("number"),
          amount: nullable("number"),
          neededBy: nullable("string"),
        },
      },
    },
    subtotal: nullable("number"),
    tax: nullable("number"),
    freight: nullable("number"),
    total: nullable("number"),
    unsure: { type: "array", items: { type: "string" } },
  },
} as const;

/** Clean whatever came back into a ReadDoc: numbers as numbers, dates as YYYY-MM-DD or null, no empty lines. */
export function cleanDoc(raw: Partial<Record<keyof ReadDoc, unknown>>): ReadDoc {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null);
  const num = (v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^0-9.\-]/g, "")) : NaN;
    return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
  };
  const day = (v: unknown) => {
    const s = str(v);
    return s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
  };
  const lines = (Array.isArray(raw.lines) ? raw.lines : [])
    .map((l) => l as Record<string, unknown>)
    .map((l) => ({ partNo: str(l.partNo), description: str(l.description) ?? str(l.partNo) ?? "", qty: num(l.qty), unitPrice: num(l.unitPrice), amount: num(l.amount), neededBy: day(l.neededBy) }))
    .filter((l) => l.description || l.qty != null || l.amount != null)
    .slice(0, 200);
  return {
    partyName: str(raw.partyName),
    partyEmail: str(raw.partyEmail)?.toLowerCase() ?? null,
    partyAddress: str(raw.partyAddress),
    number: str(raw.number),
    date: day(raw.date),
    dueDate: day(raw.dueDate),
    neededBy: day(raw.neededBy),
    poNumber: str(raw.poNumber),
    terms: str(raw.terms),
    currency: str(raw.currency)?.toUpperCase().slice(0, 3) ?? null,
    shipTo: str(raw.shipTo),
    notes: str(raw.notes),
    lines,
    subtotal: num(raw.subtotal),
    tax: num(raw.tax),
    freight: num(raw.freight),
    total: num(raw.total),
    unsure: Array.isArray(raw.unsure) ? raw.unsure.map(String).slice(0, 60) : [],
  };
}
