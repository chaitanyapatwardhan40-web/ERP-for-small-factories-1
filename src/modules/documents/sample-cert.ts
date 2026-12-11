import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/**
 * The paperwork that comes with material and with parts back from a vendor, as
 * a PDF: a mill's test report for a heat of bar or plate, and a processor's
 * certificate for parts it anodized, passivated or coated. Used for the sample
 * companies, so every cert in the demo opens without anything stored on disk.
 * Each says at the foot that it is a sample: none is a mill's or a vendor's own
 * record. They carry no date: the sample companies move forward a day at a
 * time, and a date printed here would not.
 */
export type SampleCert =
  | { kind: "mill"; from: string; to: string; po: string; material: string; heat: string; qty: string }
  | { kind: "process"; from: string; to: string; po: string; part: string; rev: string; qty: string; process: string };

const KEY = "sample:cert:";

/** The storage key of a sample cert: it is drawn again each time it is opened. */
export function sampleCertKey(c: SampleCert): string {
  return KEY + Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function isSampleCertKey(key: string): boolean {
  return key.startsWith(KEY);
}

export function sampleCertFromKey(key: string): SampleCert {
  const d = JSON.parse(Buffer.from(key.slice(KEY.length), "base64url").toString("utf8")) as Record<string, unknown>;
  const s = (v: unknown, max = 80) => String(v ?? "").slice(0, max);
  if (d.kind === "process") return { kind: "process", from: s(d.from), to: s(d.to), po: s(d.po, 30), part: s(d.part, 40), rev: s(d.rev, 8), qty: s(d.qty, 30), process: s(d.process) };
  return { kind: "mill", from: s(d.from), to: s(d.to), po: s(d.po, 30), material: s(d.material), heat: s(d.heat, 30), qty: s(d.qty, 30) };
}

/** A rough size for the attachment row; the file itself is drawn when opened. */
export const SAMPLE_CERT_BYTES = 2600;

const W1252 = (s: string) => s.replace(/[^\x20-\x7e -ÿ]/g, (ch) => ({ "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "..." })[ch] ?? "?");
const ink = rgb(0.12, 0.14, 0.17);
const soft = rgb(0.42, 0.45, 0.5);
const rule = rgb(0.75, 0.77, 0.8);

function text(page: PDFPage, s: string, x: number, y: number, font: PDFFont, size = 9, align: "left" | "right" | "center" = "left", color = ink) {
  const t = W1252(s);
  const w = font.widthOfTextAtSize(t, size);
  page.drawText(t, { x: align === "left" ? x : align === "center" ? x - w / 2 : x - w, y, size, font, color });
}

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return Math.abs(h);
}

type Grade = { spec: string; chem: [string, number, number][]; mech: [string, string][] };

/** What the material is, read from its name: the spec it is sold to, a typical analysis and typical properties. */
function gradeOf(material: string): Grade {
  const m = material.toLowerCase();
  const shape = /plate|sheet/.test(m) ? "flat" : /tube/.test(m) ? "tube" : "bar";
  if (/6061/.test(m))
    return {
      spec: shape === "flat" ? "ASTM B209, 6061-T6" : "ASTM B221, 6061-T6",
      chem: [["Si", 0.62, 2], ["Fe", 0.31, 2], ["Cu", 0.24, 2], ["Mn", 0.08, 2], ["Mg", 0.95, 2], ["Cr", 0.11, 2], ["Zn", 0.05, 2], ["Ti", 0.02, 2]],
      mech: [["Tensile", "46.2 ksi"], ["Yield", "41.0 ksi"], ["Elongation", "13 %"], ["Hardness", "97 HB"]],
    };
  if (/316/.test(m))
    return {
      spec: shape === "flat" ? "ASTM A240, 316/316L" : "ASTM A276, 316/316L",
      chem: [["C", 0.021, 3], ["Mn", 1.42, 2], ["P", 0.031, 3], ["S", 0.024, 3], ["Si", 0.41, 2], ["Cr", 16.6, 1], ["Ni", 10.1, 1], ["Mo", 2.03, 2]],
      mech: [["Tensile", "86.5 ksi"], ["Yield", "42.3 ksi"], ["Elongation", "52 %"], ["Hardness", "82 HRB"]],
    };
  if (/304/.test(m))
    return {
      spec: shape === "flat" ? "ASTM A240, 304/304L" : "ASTM A276, 304/304L",
      chem: [["C", 0.024, 3], ["Mn", 1.21, 2], ["P", 0.03, 3], ["S", 0.002, 3], ["Si", 0.44, 2], ["Cr", 18.2, 1], ["Ni", 8.1, 1]],
      mech: [["Tensile", "91.0 ksi"], ["Yield", "41.5 ksi"], ["Elongation", "55 %"], ["Hardness", "84 HRB"]],
    };
  if (/1018/.test(m))
    return {
      spec: "ASTM A108, 1018 cold finished",
      chem: [["C", 0.17, 2], ["Mn", 0.74, 2], ["P", 0.012, 3], ["S", 0.021, 3], ["Si", 0.2, 2]],
      mech: [["Tensile", "68.0 ksi"], ["Yield", "57.5 ksi"], ["Elongation", "17 %"], ["Hardness", "131 HB"]],
    };
  return {
    spec: shape === "tube" ? "ASTM A500 Grade B" : shape === "flat" ? "ASTM A1008 CS Type B" : "ASTM A36",
    chem: [["C", shape === "flat" ? 0.06 : 0.19, 2], ["Mn", shape === "flat" ? 0.35 : 0.82, 2], ["P", 0.01, 3], ["S", 0.008, 3], ["Si", 0.02, 2], ["Al", 0.04, 2]],
    mech: shape === "flat" ? [["Tensile", "48.0 ksi"], ["Yield", "31.5 ksi"], ["Elongation", "38 %"], ["Hardness", "58 HRB"]] : [["Tensile", "62.0 ksi"], ["Yield", "50.5 ksi"], ["Elongation", "27 %"], ["Hardness", "74 HRB"]],
  };
}

/** What the processor did, read from the step's name: the spec it certifies to and what it checked. */
function processOf(process: string): { spec: string; checks: [string, string][] } {
  const p = process.toLowerCase();
  if (/anodi[sz]e/.test(p)) return { spec: `MIL-A-8625 Type II, ${/clear/.test(p) ? "Class 1 (undyed)" : "Class 2 (dyed)"}`, checks: [["Coating thickness", "0.0004 in"], ["Seal", "Pass"], ["Appearance", "Uniform, no burns or rack marks on faces"]] };
  if (/passivat/.test(p)) return { spec: "ASTM A967, citric", checks: [["Water immersion", "Pass"], ["Copper sulfate", "Pass"], ["Appearance", "Clean, no etching"]] };
  if (/powder/.test(p)) return { spec: "Powder coat per drawing", checks: [["Film thickness", "2.8 mil"], ["Cure", "Verified"], ["Adhesion", "Pass"]] };
  if (/heat treat|harden|temper/.test(p)) return { spec: "Heat treat per drawing", checks: [["Hardness", "Within the range on the drawing"], ["Furnace chart", "On file"]] };
  if (/plat|zinc|nickel/.test(p)) return { spec: "Plating per drawing", checks: [["Thickness", "0.0003 in"], ["Adhesion", "Pass"], ["Appearance", "Uniform"]] };
  return { spec: "Per the purchase order and drawing", checks: [["Result", "Conforms"]] };
}

function frame(page: PDFPage, bold: PDFFont, font: PDFFont, from: string, title: string) {
  text(page, from, 54, 728, bold, 16);
  text(page, title, 558, 730, bold, 11, "right");
  page.drawLine({ start: { x: 54, y: 716 }, end: { x: 558, y: 716 }, thickness: 1.2, color: ink });
  text(page, "Sample document drawn for the demo company. Not a mill's or a vendor's record.", 306, 40, font, 7.5, "center", soft);
}

/** A two-column block of label and value rows; returns the y under it. */
function facts(page: PDFPage, bold: PDFFont, font: PDFFont, rows: [string, string][], y: number): number {
  for (const [i, [label, value]] of rows.entries()) {
    const x = i % 2 === 0 ? 54 : 320;
    const at = y - Math.floor(i / 2) * 34;
    text(page, label.toUpperCase(), x, at, font, 7, "left", soft);
    text(page, value || "-", x, at - 13, bold, 10.5);
  }
  return y - Math.ceil(rows.length / 2) * 34;
}

function sign(page: PDFPage, font: PDFFont, y: number, who: string) {
  page.drawLine({ start: { x: 54, y }, end: { x: 250, y }, thickness: 0.6, color: ink });
  text(page, who, 54, y - 11, font, 8, "left", soft);
}

export async function renderSampleCert(c: SampleCert): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setProducer("Kitwise sample certs");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([612, 792]);
  if (c.kind === "mill") {
    const g = gradeOf(c.material);
    const h = hash(c.heat);
    pdf.setTitle(`Material test report, heat ${c.heat}`);
    frame(page, bold, font, c.from, "CERTIFIED MATERIAL TEST REPORT");
    let y = facts(page, bold, font, [["Sold to", c.to], ["Customer PO", c.po], ["Material", c.material], ["Specification", g.spec], ["Heat number", c.heat], ["Quantity", c.qty]], 690);
    y -= 12;
    text(page, "CHEMICAL ANALYSIS, WEIGHT %", 54, y, bold, 8.5);
    y -= 10;
    page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.6, color: rule });
    const col = 504 / g.chem.length;
    for (const [i, [el, value, places]] of g.chem.entries()) {
      // Each heat reads a little differently: a few percent either way, the same every time the cert is opened.
      const read = value * (1 + (((h >> (i * 3)) % 9) - 4) / 100);
      text(page, el, 54 + col * i + col / 2, y - 16, bold, 10, "center");
      text(page, read.toFixed(places), 54 + col * i + col / 2, y - 32, font, 10, "center");
    }
    y -= 42;
    page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.6, color: rule });
    y -= 26;
    text(page, "MECHANICAL PROPERTIES", 54, y, bold, 8.5);
    y -= 10;
    page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.6, color: rule });
    for (const [i, [label, value]] of g.mech.entries()) {
      text(page, label, 54 + 126 * i + 63, y - 16, bold, 10, "center");
      text(page, value, 54 + 126 * i + 63, y - 32, font, 10, "center");
    }
    y -= 42;
    page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.6, color: rule });
    y -= 30;
    for (const [i, line] of ["We certify that the material described above was produced and tested in accordance with", "the specification shown, and that the results reported are a true copy of our records.", "Melted and manufactured in the USA. No weld repair. Free of mercury contamination."].entries()) text(page, line, 54, y - i * 13, font, 9.5);
    sign(page, font, y - 90, "Quality assurance");
  } else {
    const p = processOf(c.process);
    pdf.setTitle(`Certificate of conformance, ${c.part}`);
    frame(page, bold, font, c.from, "CERTIFICATE OF CONFORMANCE");
    let y = facts(page, bold, font, [["Customer", c.to], ["Customer PO", c.po], ["Part number", `${c.part}${c.rev ? `  rev ${c.rev}` : ""}`], ["Quantity", c.qty], ["Process", c.process], ["Specification", p.spec], ["Our lot", `L${String(hash(`${c.po}${c.part}`) % 100000).padStart(5, "0")}`]], 690);
    y -= 12;
    text(page, "RESULTS", 54, y, bold, 8.5);
    y -= 10;
    page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 0.6, color: rule });
    for (const [label, value] of p.checks) {
      y -= 20;
      text(page, label, 54, y, font, 10);
      text(page, value, 558, y, bold, 10, "right");
      page.drawLine({ start: { x: 54, y: y - 7 }, end: { x: 558, y: y - 7 }, thickness: 0.4, color: rule });
    }
    y -= 40;
    for (const [i, line] of ["We certify that the parts listed were processed in accordance with the specification shown", "and the requirements of the customer's purchase order. Process records are on file."].entries()) text(page, line, 54, y - i * 13, font, 9.5);
    sign(page, font, y - 80, "Quality");
  }
  return pdf.save();
}
