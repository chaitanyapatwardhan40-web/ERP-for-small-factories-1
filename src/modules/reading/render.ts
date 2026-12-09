import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/**
 * A plain invoice or purchase order as a PDF, laid out the way accounting and
 * ordering software prints them: the sender at the top, the number and dates
 * on the right, a table of lines, the totals under it. Used for the sample
 * documents anyone can try reading, and by the tests.
 */
export type PdfParty = { name: string; lines: string[] };
export type PdfLine = { partNo?: string | null; description: string; qty: number; unitPrice: number; neededBy?: string | null };
export type PdfDoc = {
  title: "INVOICE" | "PURCHASE ORDER";
  from: PdfParty & { email?: string | null; phone?: string | null };
  to: PdfParty;
  toLabel: string;
  meta: [string, string][];
  shipTo?: PdfParty | null;
  lines: PdfLine[];
  freight?: number;
  taxRate?: number;
  notes?: string | null;
  /** Columns with a "Need by" date on each line (a customer's PO). */
  lineDates?: boolean;
};

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const qtyText = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const W1252 = (s: string) => s.replace(/[^\x20-\x7e -ÿ]/g, (ch) => ({ "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "..." })[ch] ?? "?");

function text(page: PDFPage, s: string, x: number, y: number, font: PDFFont, size = 9.5, right = false) {
  const t = W1252(s);
  const dx = right ? font.widthOfTextAtSize(t, size) : 0;
  page.drawText(t, { x: x - dx, y, size, font, color: rgb(0.1, 0.12, 0.14) });
}

function fit(s: string, font: PDFFont, size: number, max: number): string {
  let t = W1252(s);
  while (t.length > 3 && font.widthOfTextAtSize(t, size) > max) t = t.slice(0, -2);
  return t === W1252(s) ? t : `${t.trimEnd()}...`;
}

export async function renderDocPdf(doc: PdfDoc): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${doc.title} ${doc.meta[0]?.[1] ?? ""}`.trim());
  pdf.setProducer("Kitwise sample documents");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([612, 792]);
  const left = 50, right = 562;
  // The sender.
  text(page, doc.from.name, left, 740, bold, 17);
  let y = 722;
  for (const l of [...doc.from.lines, doc.from.phone, doc.from.email].filter(Boolean) as string[]) {
    text(page, l, left, y, font, 9);
    y -= 12;
  }
  // The title, the number and the dates.
  text(page, doc.title, right, 740, bold, 17, true);
  let my = 716;
  for (const [k, v] of doc.meta) {
    text(page, `${k}:`, 420, my, bold, 9.5);
    text(page, v, right, my, font, 9.5, true);
    my -= 14;
  }
  // Who it is to, and where it goes.
  let by = Math.min(y, my) - 18;
  text(page, doc.toLabel, left, by, bold, 9.5);
  if (doc.shipTo) text(page, "Ship to", 320, by, bold, 9.5);
  let ty = by - 13;
  for (const l of [doc.to.name, ...doc.to.lines]) {
    text(page, l, left, ty, font, 9.5);
    ty -= 12;
  }
  if (doc.shipTo) {
    let sy = by - 13;
    for (const l of [doc.shipTo.name, ...doc.shipTo.lines]) {
      text(page, l, 320, sy, font, 9.5);
      sy -= 12;
    }
    ty = Math.min(ty, sy);
  }
  by = ty - 22;
  // The table.
  // The item column is as wide as the longest code in it.
  const partW = Math.min(150, Math.max(70, ...doc.lines.map((l) => (l.partNo ? font.widthOfTextAtSize(W1252(l.partNo), 9.5) + 14 : 0))));
  const cols = doc.lineDates
    ? { qty: left, part: left + 42, desc: left + 42 + partW, date: 382, price: 490, amount: right }
    : { qty: left, part: left + 42, desc: left + 42 + partW, date: 0, price: 470, amount: right };
  const head = (yy: number) => {
    page.drawRectangle({ x: left - 4, y: yy - 4, width: right - left + 8, height: 16, color: rgb(0.93, 0.93, 0.91) });
    text(page, "Qty", cols.qty, yy, bold);
    text(page, "Item", cols.part, yy, bold);
    text(page, "Description", cols.desc, yy, bold);
    if (doc.lineDates) text(page, "Need by", cols.date, yy, bold);
    text(page, "Unit price", cols.price, yy, bold, 9.5, true);
    text(page, "Amount", cols.amount, yy, bold, 9.5, true);
  };
  head(by);
  let ry = by - 18;
  let subtotal = 0;
  for (const l of doc.lines) {
    if (ry < 120) {
      page = pdf.addPage([612, 792]);
      head(740);
      ry = 722;
    }
    const amount = Math.round(l.qty * l.unitPrice * 100) / 100;
    subtotal += amount;
    text(page, qtyText(l.qty), cols.qty, ry, font);
    if (l.partNo) text(page, fit(l.partNo, font, 9.5, cols.desc - cols.part - 8), cols.part, ry, font);
    text(page, fit(l.description, font, 9.5, (doc.lineDates ? cols.date : cols.price - 60) - cols.desc - 10), cols.desc, ry, font);
    if (doc.lineDates && l.neededBy) text(page, l.neededBy, cols.date, ry, font);
    text(page, price(l.unitPrice), cols.price, ry, font, 9.5, true);
    text(page, money(amount), cols.amount, ry, font, 9.5, true);
    ry -= 15;
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const freight = doc.freight ?? 0;
  const tax = Math.round(subtotal * (doc.taxRate ?? 0) * 100) / 100;
  const total = Math.round((subtotal + freight + tax) * 100) / 100;
  ry -= 8;
  page.drawLine({ start: { x: 380, y: ry + 10 }, end: { x: right, y: ry + 10 }, thickness: 0.6, color: rgb(0.7, 0.7, 0.7) });
  const sums: [string, number, boolean][] = [["Subtotal", subtotal, false]];
  if (freight) sums.push(["Freight", freight, false]);
  if (doc.taxRate) sums.push([`Sales tax ${(doc.taxRate * 100).toFixed(2)}%`, tax, false]);
  sums.push([doc.title === "INVOICE" ? "Total due" : "Order total", total, true]);
  for (const [k, v, strong] of sums) {
    text(page, k, 400, ry, strong ? bold : font, strong ? 10.5 : 9.5);
    text(page, `$${money(v)}`, right, ry, strong ? bold : font, strong ? 10.5 : 9.5, true);
    ry -= 15;
  }
  if (doc.notes) {
    ry -= 14;
    text(page, "Notes", left, ry, bold);
    text(page, fit(doc.notes, font, 9, right - left), left, ry - 13, font, 9);
  }
  return pdf.save();
}
