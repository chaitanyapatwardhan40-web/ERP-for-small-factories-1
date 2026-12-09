import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { pdfLines } from "./pdf";
import { parseAmount, parseDate, readFromLines } from "./text";
import { renderDocPdf } from "./render";

/** Reading bills and purchase orders from a PDF's own text, with no model. */
describe("reading a PDF's own text", () => {
  it("reads amounts and dates the ways documents write them", () => {
    expect(parseAmount("$1,234.50")).toBe(1234.5);
    expect(parseAmount("1.234,50")).toBe(1234.5);
    expect(parseAmount("12,50")).toBe(12.5);
    expect(parseAmount("1,250")).toBe(1250);
    expect(parseAmount("(45.00)")).toBe(-45);
    expect(parseAmount("USD 99")).toBe(99);
    expect(parseAmount("abc")).toBeNull();
    expect(parseDate("2026-12-08")).toBe("2026-12-08");
    expect(parseDate("12/08/2026")).toBe("2026-12-08");
    expect(parseDate("31/12/2026")).toBe("2026-12-31");
    expect(parseDate("08.12.2026")).toBe("2026-12-08");
    expect(parseDate("Dec 8, 2026")).toBe("2026-12-08");
    expect(parseDate("8 December 2026")).toBe("2026-12-08");
    expect(parseDate("Sept 3rd, 2026")).toBe("2026-09-03");
    expect(parseDate("02/30/2026")).toBeNull();
  });

  it("reads a vendor's invoice: who sent it, the number, our PO, the lines and the totals", async () => {
    const bytes = await renderDocPdf({
      title: "INVOICE",
      from: { name: "Acme Fasteners Inc.", lines: ["400 Industrial Way", "Dayton, OH 45402"], email: "billing@acmefasteners.example" },
      to: { name: "Northline Kitting & Assembly", lines: ["12 Harbor Rd", "Erie, PA 16501"] },
      toLabel: "Bill to",
      meta: [
        ["Invoice No", "AF-20931"],
        ["Invoice date", "Dec 2, 2026"],
        ["Due date", "Jan 1, 2027"],
        ["Your PO", "PO-00042"],
        ["Terms", "Net 30"],
      ],
      lines: [
        { partNo: "AF-M6-20", description: "Screw M6 x 20 zinc, box of 500", qty: 4, unitPrice: 31.2 },
        { partNo: "AF-NUT-M6", description: "Hex nut M6 zinc, box of 1000", qty: 2, unitPrice: 18.75 },
        { partNo: null, description: "Washer M6 flat", qty: 1500, unitPrice: 0.021 },
      ],
      freight: 24.5,
      taxRate: 0.0725,
    });
    const { pages, lines } = await pdfLines(bytes);
    expect(pages).toBe(1);
    const doc = readFromLines(lines, { kind: "bill", ourName: "Northline Kitting & Assembly", parties: [{ name: "Acme Fasteners", email: null }, { name: "Midwest Steel Supply" }] });
    expect(doc).toMatchObject({ partyName: "Acme Fasteners", partyEmail: "billing@acmefasteners.example", number: "AF-20931", date: "2026-12-02", dueDate: "2027-01-01", poNumber: "PO-00042", terms: "Net 30" });
    expect(doc.lines).toHaveLength(3);
    expect(doc.lines[0]).toMatchObject({ partNo: "AF-M6-20", description: "Screw M6 x 20 zinc, box of 500", qty: 4, unitPrice: 31.2, amount: 124.8 });
    expect(doc.lines[2]).toMatchObject({ partNo: null, qty: 1500, amount: 31.5 });
    expect(doc.subtotal).toBe(193.8);
    expect(doc.freight).toBe(24.5);
    expect(doc.tax).toBe(14.05);
    expect(doc.total).toBe(232.35);
    expect(doc.unsure).toEqual([]);
  });

  it("reads a customer's purchase order with dates on its lines and where it ships", async () => {
    const bytes = await renderDocPdf({
      title: "PURCHASE ORDER",
      from: { name: "Harbor Grill", lines: ["88 Wharf St", "Savannah, GA 31401"], email: "orders@harborgrill.example" },
      to: { name: "Tidewater Restaurant Supply", lines: ["5 Commerce Blvd", "Savannah, GA 31405"] },
      toLabel: "Vendor",
      shipTo: { name: "Harbor Grill kitchen", lines: ["88 Wharf St, back door", "Savannah, GA 31401"] },
      meta: [
        ["PO Number", "HG-4471"],
        ["Order date", "12/08/2026"],
        ["Required by", "12/18/2026"],
      ],
      lines: [
        { partNo: "TRS-NAP-500", description: "Napkins, white, case of 500", qty: 6, unitPrice: 21.5, neededBy: "12/18/2026" },
        { description: "Fryer oil 35 lb jug", qty: 4, unitPrice: 38, neededBy: "12/15/2026" },
      ],
      lineDates: true,
    });
    const { lines } = await pdfLines(bytes);
    const doc = readFromLines(lines, { kind: "order", ourName: "Tidewater Restaurant Supply", parties: [{ name: "Harbor Grill", email: "orders@harborgrill.example" }] });
    expect(doc).toMatchObject({ partyName: "Harbor Grill", number: "HG-4471", date: "2026-12-08", neededBy: "2026-12-18" });
    expect(doc.shipTo).toMatch(/^Harbor Grill kitchen, 88 Wharf St, back door, Savannah, GA 31401$/);
    expect(doc.lines.map((l) => [l.partNo, l.qty, l.unitPrice, l.neededBy])).toEqual([
      ["TRS-NAP-500", 6, 21.5, "2026-12-18"],
      [null, 4, 38, "2026-12-15"],
    ]);
    expect(doc.total).toBe(281);
  });

  it("finds lines with no header row by their quantity, price and amount, and says what it is unsure of", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const put = (s: string, x: number, y: number, size = 10) => page.drawText(s, { x, y, size, font });
    put("Bright Paper Co", 50, 740, 16);
    put("Invoice", 50, 700);
    put("Number 7781", 50, 686);
    put("2 x Copy paper A4 ream 4.50 9.00", 50, 600);
    put("3 Toner cartridge black 62.00 186.00", 50, 585);
    put("Total 195.00", 50, 540);
    const { lines } = await pdfLines(await pdf.save());
    const doc = readFromLines(lines, { kind: "bill", ourName: "Second Street Coffee" });
    expect(doc.partyName).toBe("Bright Paper Co");
    expect(doc.unsure).toContain("partyName");
    expect(doc.lines.map((l) => [l.description, l.qty, l.amount])).toEqual([
      ["x Copy paper A4 ream", 2, 9],
      ["Toner cartridge black", 3, 186],
    ]);
    expect(doc.total).toBe(195);
  });

  it("says so when a PDF has no text to read", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const { lines } = await pdfLines(await pdf.save());
    expect(readFromLines(lines, { kind: "bill", ourName: "Us" }).unsure).toEqual(["everything"]);
  });
});
