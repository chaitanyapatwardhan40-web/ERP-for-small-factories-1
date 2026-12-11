import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/**
 * A customer's part drawing as a PDF, drawn the way a small machined or formed
 * part is detailed: a plan view with its holes, an edge view with the
 * thickness, the dimensions, notes, a revision block and a title block. Used
 * for the sample company's parts and the "use a sample drawing" button, so the
 * demo has drawings that open without anything stored on disk.
 */
export type SampleDrawing = {
  /** Whose drawing it is: the customer's name in the title block. */
  company: string;
  partNo: string;
  rev: string;
  title: string;
  material: string;
  finish?: string | null;
};

const KEY = "sample:drawing:";

/** The storage key of a sample drawing: it is drawn again each time it is opened. */
export function sampleDrawingKey(d: SampleDrawing): string {
  return KEY + Buffer.from(JSON.stringify(d), "utf8").toString("base64url");
}

export function isSampleDrawingKey(key: string): boolean {
  return key.startsWith(KEY);
}

export function sampleDrawingFromKey(key: string): SampleDrawing {
  const d = JSON.parse(Buffer.from(key.slice(KEY.length), "base64url").toString("utf8")) as Partial<SampleDrawing>;
  const s = (v: unknown, max = 80) => String(v ?? "").slice(0, max);
  return { company: s(d.company), partNo: s(d.partNo, 40), rev: s(d.rev, 8), title: s(d.title), material: s(d.material), finish: d.finish ? s(d.finish) : null };
}

const W1252 = (s: string) => s.replace(/[^\x20-\x7e -ÿ]/g, (ch) => ({ "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", "Ø": "DIA ", "±": "+/-" })[ch] ?? "?");
const ink = rgb(0.12, 0.14, 0.17);
const thin = rgb(0.35, 0.38, 0.42);

function text(page: PDFPage, s: string, x: number, y: number, font: PDFFont, size = 8, align: "left" | "center" | "right" = "left") {
  const t = W1252(s);
  const w = font.widthOfTextAtSize(t, size);
  page.drawText(t, { x: align === "left" ? x : align === "center" ? x - w / 2 : x - w, y, size, font, color: ink });
}

/** A number from the part number, so each part's drawing has its own size and holes. */
function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return Math.abs(h);
}

function dimH(page: PDFPage, font: PDFFont, x1: number, x2: number, y: number, label: string) {
  page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.5, color: thin });
  for (const x of [x1, x2]) page.drawLine({ start: { x, y: y - 4 }, end: { x, y: y + 4 }, thickness: 0.5, color: thin });
  const w = font.widthOfTextAtSize(label, 8) + 6;
  page.drawRectangle({ x: (x1 + x2) / 2 - w / 2, y: y - 4, width: w, height: 9, color: rgb(1, 1, 1) });
  text(page, label, (x1 + x2) / 2, y - 2.5, font, 8, "center");
}

function dimV(page: PDFPage, font: PDFFont, y1: number, y2: number, x: number, label: string) {
  page.drawLine({ start: { x, y: y1 }, end: { x, y: y2 }, thickness: 0.5, color: thin });
  for (const y of [y1, y2]) page.drawLine({ start: { x: x - 4, y }, end: { x: x + 4, y }, thickness: 0.5, color: thin });
  const w = font.widthOfTextAtSize(label, 8) + 6;
  page.drawRectangle({ x: x - w / 2, y: (y1 + y2) / 2 - 4, width: w, height: 9, color: rgb(1, 1, 1) });
  text(page, label, x, (y1 + y2) / 2 - 2.5, font, 8, "center");
}

export async function renderSampleDrawing(d: SampleDrawing): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${d.partNo} rev ${d.rev}`);
  pdf.setProducer("Kitwise sample drawings");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([792, 612]);
  // Border and zones.
  page.drawRectangle({ x: 18, y: 18, width: 756, height: 576, borderColor: ink, borderWidth: 1.2 });
  page.drawRectangle({ x: 26, y: 26, width: 740, height: 560, borderColor: ink, borderWidth: 0.6 });

  // The part: a plate W x H x T with holes, its size from the part number.
  const h = hash(d.partNo);
  const W = [3.0, 3.5, 4.0, 4.5, 5.0, 6.0][h % 6];
  const H = [1.5, 2.0, 2.5, 3.0][(h >> 3) % 4];
  const T = [0.125, 0.188, 0.25, 0.375, 0.5][(h >> 6) % 5];
  const holes = 2 + ((h >> 9) % 3);
  const holeDia = [0.166, 0.201, 0.257, 0.281][(h >> 12) % 4];
  const scale = Math.min(300 / W, 200 / H);
  const ox = 90, oy = 230;
  const pw = W * scale, ph = H * scale;
  page.drawRectangle({ x: ox, y: oy, width: pw, height: ph, borderColor: ink, borderWidth: 1.1 });
  const inset = 0.375;
  const pitch = holes > 1 ? (W - 2 * inset) / (holes - 1) : 0;
  for (let i = 0; i < holes; i++) {
    const cx = ox + (inset + i * pitch) * scale;
    for (const cy of [oy + inset * scale, oy + ph - inset * scale]) {
      page.drawCircle({ x: cx, y: cy, size: (holeDia / 2) * scale, borderColor: ink, borderWidth: 0.9 });
      page.drawLine({ start: { x: cx - 8, y: cy }, end: { x: cx + 8, y: cy }, thickness: 0.3, color: thin, dashArray: [3, 2] });
      page.drawLine({ start: { x: cx, y: cy - 8 }, end: { x: cx, y: cy + 8 }, thickness: 0.3, color: thin, dashArray: [3, 2] });
    }
  }
  // A slot down the middle on wider parts.
  if (W >= 4.5) {
    const sw = 1.0 * scale, sh = 0.25 * scale;
    page.drawRectangle({ x: ox + pw / 2 - sw / 2, y: oy + ph / 2 - sh / 2, width: sw, height: sh, borderColor: ink, borderWidth: 0.9 });
  }
  const f3 = (n: number) => n.toFixed(3).replace(/^0/, "");
  dimH(page, font, ox, ox + pw, oy - 28, `${W.toFixed(3)}`);
  dimV(page, font, oy, oy + ph, ox - 30, `${H.toFixed(3)}`);
  dimH(page, font, ox, ox + inset * scale, oy + ph + 22, f3(inset));
  if (holes > 1) dimH(page, font, ox + inset * scale, ox + (inset + pitch) * scale, oy + ph + 22, `${f3(pitch)} TYP`);
  text(page, `${holes * 2}X DIA ${f3(holeDia)} THRU`, ox + pw + 14, oy + ph - inset * scale + 6, font, 8);
  page.drawLine({ start: { x: ox + (inset + (holes - 1) * pitch) * scale + 4, y: oy + ph - inset * scale + 3 }, end: { x: ox + pw + 12, y: oy + ph - inset * scale + 8 }, thickness: 0.4, color: thin });
  text(page, "PLAN VIEW", ox + pw / 2, oy - 52, bold, 8, "center");
  // Edge view to the right.
  const ex = ox + pw + 120;
  const et = Math.max(4, T * scale);
  page.drawRectangle({ x: ex, y: oy, width: et, height: ph, borderColor: ink, borderWidth: 1.1 });
  dimH(page, font, ex, ex + et, oy - 28, f3(T));
  text(page, "EDGE VIEW", ex + et / 2, oy - 52, bold, 8, "center");

  // Notes.
  const notes = [
    "NOTES:",
    `1. MATERIAL: ${d.material}.`,
    `2. FINISH: ${d.finish || "NONE. BREAK SHARP EDGES .005-.015."}`,
    "3. REMOVE ALL BURRS. NO TOOL MARKS ON VISIBLE FACES.",
    "4. INSPECT FIRST ARTICLE BEFORE RUNNING THE LOT.",
  ];
  notes.forEach((n, i) => text(page, n, 44, 170 - i * 13, i ? font : bold, 8));

  // Revision block, top right.
  const rx = 520, ry = 552;
  page.drawRectangle({ x: rx, y: ry - 36, width: 238, height: 36, borderColor: ink, borderWidth: 0.6 });
  page.drawLine({ start: { x: rx, y: ry - 12 }, end: { x: rx + 238, y: ry - 12 }, thickness: 0.5, color: ink });
  page.drawLine({ start: { x: rx + 34, y: ry - 36 }, end: { x: rx + 34, y: ry }, thickness: 0.5, color: ink });
  text(page, "REV", rx + 17, ry - 9, bold, 7, "center");
  text(page, "DESCRIPTION", rx + 136, ry - 9, bold, 7, "center");
  text(page, d.rev, rx + 17, ry - 27, font, 8, "center");
  text(page, d.rev === "A" ? "RELEASED" : "REVISED PER CUSTOMER CHANGE", rx + 40, ry - 27, font, 7.5);

  // Title block, bottom right.
  const tx = 476, ty = 34, tw = 282, th = 120;
  page.drawRectangle({ x: tx, y: ty, width: tw, height: th, borderColor: ink, borderWidth: 0.9 });
  for (const y of [ty + 92, ty + 64, ty + 36]) page.drawLine({ start: { x: tx, y }, end: { x: tx + tw, y }, thickness: 0.5, color: ink });
  page.drawLine({ start: { x: tx + 180, y: ty }, end: { x: tx + 180, y: ty + 64 }, thickness: 0.5, color: ink });
  text(page, d.company.toUpperCase(), tx + 8, ty + 102, bold, 10);
  text(page, "TITLE", tx + 8, ty + 84, font, 6);
  text(page, d.title.toUpperCase(), tx + 8, ty + 70, bold, 10);
  text(page, "PART NUMBER", tx + 8, ty + 56, font, 6);
  text(page, d.partNo, tx + 8, ty + 42, bold, 12);
  text(page, "REV", tx + 188, ty + 56, font, 6);
  text(page, d.rev, tx + 188, ty + 42, bold, 12);
  text(page, "UNLESS NOTED: .XX +/-.01  .XXX +/-.005  ANGLES +/-0.5", tx + 8, ty + 22, font, 6.5);
  text(page, "INCHES. DO NOT SCALE DRAWING.", tx + 8, ty + 10, font, 6.5);
  text(page, "SCALE NTS", tx + 188, ty + 22, font, 6.5);
  text(page, "SHEET 1 OF 1", tx + 188, ty + 10, font, 6.5);
  return pdf.save();
}
