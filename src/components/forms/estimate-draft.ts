import { round4 } from "@/lib/money";
import { perFromOne, priceAtMargin, type Estimate, type QuoteBreak } from "@/lib/estimate";

/**
 * A quote line's estimate as the form holds it while it is typed, shared by
 * the quote form (on the server, from a saved line) and the line editor.
 * Keys are given by the editor when it takes the rows.
 */
export type WorkCenterPick = { id: string; code: string; name: string; rate: number };
export type VendorPick = { id: string; name: string };
/** `holds` and `buy`: the stock units in the piece it is bought as, and what that piece is called, when it is bought in another unit. */
export type StockPick = { id: string; sku: string; name: string; uom?: string; cost: number; holds?: number; buy?: string | null };

/** The estimate as it is being typed: strings, so a half-typed number stays as typed. */
export type MatDraft = { key: number; itemId: string; description: string; uom: string; unitCost: string; per: string; fromOne: string };
export type StepDraft = { key: number; out: boolean; workCenterId: string; name: string; setupHours: string; runMinutes: string; vendorId: string; outsideCost: string };
export type EstimateDraft = { material: MatDraft[]; steps: StepDraft[] };
export type BreakDraft = { key: number; qty: string; unitPrice: string };

const s = (n: number | null | undefined) => (n ? String(n) : "");

export function draftFrom(e: Estimate | null | undefined): EstimateDraft {
  return {
    material: (e?.material ?? []).map((m) => ({ key: 0, itemId: m.itemId ?? "", description: m.itemId ? "" : m.description, uom: m.uom, unitCost: s(m.unitCost), per: s(m.per), fromOne: s(m.fromOne) })),
    steps: (e?.steps ?? []).map((st) => ({ key: 0, out: !st.workCenterId && (!!st.vendorId || st.outsideCost > 0), workCenterId: st.workCenterId ?? "", name: st.name, setupHours: s(st.setupHours), runMinutes: s(st.runMinutes), vendorId: st.vendorId ?? "", outsideCost: s(st.outsideCost) })),
  };
}

/** A typed number when it is above zero, else zero. */
export const positive = (v: string) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const n = positive;

/** The draft as numbers, the way the server will keep it: stock at its cost in Items, 16 from one as 0.0625 a part. */
export function estimateFrom(d: EstimateDraft, stock: StockPick[]): Estimate {
  return {
    material: d.material
      .filter((m) => m.itemId || m.description.trim())
      .map((m) => {
        const it = stock.find((x) => x.id === m.itemId);
        const fromOne = n(m.fromOne);
        return { itemId: it?.id ?? null, description: it ? it.name : m.description.trim(), uom: it?.uom ?? (m.uom.trim() || "ea"), unitCost: it ? round4(it.cost) : round4(n(m.unitCost)), per: fromOne ? perFromOne(fromOne, it?.holds ?? 1) : round4(n(m.per)), fromOne: fromOne || null };
      }),
    steps: d.steps
      .filter((st) => st.workCenterId || st.vendorId || n(st.setupHours) || n(st.runMinutes) || n(st.outsideCost))
      .map((st) => ({ name: st.name.trim(), workCenterId: st.out ? null : st.workCenterId || null, setupHours: st.out ? 0 : n(st.setupHours), runMinutes: st.out ? 0 : n(st.runMinutes), vendorId: st.out ? st.vendorId || null : null, outsideCost: st.out ? n(st.outsideCost) : 0 })),
  };
}

/** What a saved quote line gives the line editor to start from. */
export type QuoteRowInit = {
  id: string;
  itemId: string;
  description: string;
  qty: string;
  unitPrice: string;
  materialCost: string;
  laborCost: string;
  outsideCost: string;
  overheadCost: string;
  marginPct: string;
  leadTimeDays: string;
  discountPct: string;
  partNo: string;
  revision: string;
  est: EstimateDraft;
  breaks: BreakDraft[];
};

/** A saved quote line as the editor's row: its estimate and other quantities ready to change. */
export function rowFromQuoteLine(l: {
  id: string;
  itemId: string | null;
  description: string;
  qty: number;
  unitPrice: number;
  materialCost: number;
  laborCost: number;
  outsideCost: number;
  overheadCost: number;
  marginPct: number;
  leadTimeDays: number;
  discountPct: number;
  partNo: string | null;
  revision: string | null;
  estimate: Parameters<typeof draftFrom>[0];
  breaks: QuoteBreak[];
}): QuoteRowInit {
  const est = draftFrom(l.estimate);
  const costed = !l.itemId && (est.material.length > 0 || est.steps.length > 0);
  return {
    id: l.id,
    itemId: l.itemId ?? "",
    description: l.description,
    qty: String(l.qty),
    // A price the margin made is left blank, so it follows the estimate and the margin when they change.
    unitPrice: costed && Number(l.unitPrice) === priceAtMargin(round4(Number(l.materialCost) + Number(l.laborCost) + Number(l.outsideCost) + Number(l.overheadCost)), Number(l.marginPct)) ? "" : String(l.unitPrice),
    materialCost: Number(l.materialCost) ? String(l.materialCost) : "",
    laborCost: Number(l.laborCost) ? String(l.laborCost) : "",
    outsideCost: Number(l.outsideCost) ? String(l.outsideCost) : "",
    overheadCost: Number(l.overheadCost) ? String(l.overheadCost) : "",
    marginPct: String(l.marginPct),
    leadTimeDays: String(l.leadTimeDays),
    discountPct: Number(l.discountPct) ? String(l.discountPct) : "",
    partNo: l.partNo ?? "",
    revision: l.revision ?? "",
    est,
    // The same for the other quantities: a price the margin made is left blank, a typed one is kept.
    breaks: l.breaks.map((b) => ({ key: 0, qty: String(b.qty), unitPrice: b.unitPrice === priceAtMargin(round4(b.materialCost + b.laborCost + b.outsideCost + b.overheadCost), Number(l.marginPct)) ? "" : String(b.unitPrice) })),
  };
}
