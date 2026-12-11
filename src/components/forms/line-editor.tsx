"use client";

import { useEffect, useRef, useState } from "react";
import { costAt, type CostModel } from "@/lib/costing";
import { round2, round4, fmtUnitPrice, priceText } from "@/lib/money";
import { buyUnit, costPerBuy, qtyWords, unitWord } from "@/lib/units";
import { estimateModel, hasEstimate, priceAtMargin } from "@/lib/estimate";
import type { PartHistory } from "@/modules/sales/history";
import { EstimatePanel, nextKey } from "./estimate-panel";
import { estimateFrom, type BreakDraft, type EstimateDraft, type StockPick, type VendorPick, type WorkCenterPick } from "./estimate-draft";

export type PickItem = { id: string; sku: string; name: string; type: string; uom?: string; purchaseUom?: string | null; purchaseFactor?: number; revision?: string; salesPrice: number; standardCost: number; lastCost: number; avgCost: number };

type Mode = "quote" | "order" | "po";

export type LineRow = {
  key: number;
  /** The saved line's id, so what is attached to it stays with it. */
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
  promisedDate: string;
  expectedDate: string;
  vendorPartNo: string;
  notes: string;
  /** Quotes: a part not in Items yet, by the customer's number and revision, and what it is built from. */
  partNo: string;
  revision: string;
  est: EstimateDraft;
  /** Quotes: the line priced at other quantities. */
  breaks: BreakDraft[];
  /** Quotes: the estimate and quantities panel is open. */
  open: boolean;
  /** True while the price came from the price list, so it follows the quantity. */
  autoPrice?: boolean;
  /** True while the costs came from the part's cost build-up, so its setup follows the quantity. */
  autoCost?: boolean;
};

export type PriceHint = { price: number; partNo?: string | null; breaks?: { minQty: number; price: number }[] };

/** The list price for a quantity: the highest break at or below it, else the base price. */
export function hintPrice(hint: PriceHint | undefined, qty: number): number | null {
  if (!hint) return null;
  if (hint.breaks?.length) {
    const hit = [...hint.breaks].filter((b) => b.minQty <= Math.max(qty, 1)).sort((a, b) => b.minQty - a.minQty)[0];
    if (hit) return hit.price;
    return null;
  }
  return hint.price;
}

const blank = (marginPct: string): LineRow => ({
  key: nextKey(),
  id: "",
  itemId: "",
  description: "",
  qty: "1",
  unitPrice: "",
  materialCost: "",
  laborCost: "",
  outsideCost: "",
  overheadCost: "",
  marginPct,
  leadTimeDays: "14",
  discountPct: "",
  promisedDate: "",
  expectedDate: "",
  vendorPartNo: "",
  notes: "",
  partNo: "",
  revision: "",
  est: { material: [], steps: [] },
  breaks: [],
  open: false,
});

const cell = "w-full rounded border border-line bg-white px-2 py-1 text-sm";
// Number boxes keep room for their digits beside the spinner, however the table shares its width.
const numCell = `${cell} min-w-[4rem] text-right`;
const priceCell = `${cell} min-w-[5.5rem] text-right`;
const costCell = "w-full min-w-[4.25rem] rounded border border-line bg-white px-1 py-1 text-right text-sm tabular-nums";

/**
 * A cost in money: shown to the cent, typed and kept to four places. The figure sent with the form is
 * the full one, so a quote's costs add up the way the job's do.
 */
function CostInput({ name, label, value, onChange, fixed }: { name: string; label: string; value: string; onChange: (v: string) => void; fixed?: boolean }) {
  // What is being typed shows as typed; otherwise the figure shows to the cent, the same on focus so a selection holds.
  const [draft, setDraft] = useState<string | null>(null);
  const n = Number(value);
  const shown = draft ?? (value === "" || !Number.isFinite(n) ? value : n.toFixed(2));
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <input
        aria-label={label}
        data-name={name}
        inputMode="decimal"
        value={shown}
        title={fixed ? "From the estimate below" : value}
        readOnly={fixed}
        onBlur={() => setDraft(null)}
        onChange={(e) => {
          const v = e.target.value.replace(/[^0-9.]/g, "");
          setDraft(v);
          onChange(v);
        }}
        className={fixed ? `${costCell} bg-paper text-ink-2` : costCell}
      />
    </>
  );
}

const fmtMoney = (n: number) => round2(n).toLocaleString("en-US", { style: "currency", currency: "USD" });

/**
 * Repeating line rows for quotes, orders and POs. Writes inputs named
 * lines[i][field] so the server action can parse them with formLines().
 * Blank prices are resolved on the server from the price list (orders,
 * quotes) or the vendor's price list (POs). On a quote, a line with no item
 * is a part not in Items yet (with its number) or a charge (without one); its
 * estimate, and any line's other quantities, open under it.
 */
export function LineEditor({
  items,
  mode,
  defaultMarginPct = 30,
  overheadPct = 0,
  initial,
  priceHints,
  hintsByCustomer,
  costs,
  workCenters = [],
  vendors = [],
  histories,
}: {
  items: PickItem[];
  mode: Mode;
  defaultMarginPct?: number;
  overheadPct?: number;
  initial?: Partial<LineRow>[];
  /** itemId -> price or cost from a price list, shown as the placeholder. */
  priceHints?: Record<string, PriceHint>;
  /** Quotes and orders: the price hints of every customer ("" for none), following the customer picked on the form. */
  hintsByCustomer?: Record<string, Record<string, PriceHint>>;
  /** Quotes: itemId -> what a made part's cost is built from, so the setup is spread over the line's quantity. */
  costs?: Record<string, CostModel>;
  /** Quotes: for building an estimate. */
  workCenters?: WorkCenterPick[];
  vendors?: VendorPick[];
  /** Quotes: what each repeat part sold for and how its last job ran. */
  histories?: Record<string, PartHistory>;
}) {
  // Rows that came from the server get their keys here, so they never meet the keys of rows added later.
  const take = (r: Partial<LineRow>): LineRow => {
    const row = { ...blank(String(defaultMarginPct)), ...r };
    return { ...row, est: { material: row.est.material.map((m) => ({ ...m, key: nextKey() })), steps: row.est.steps.map((x) => ({ ...x, key: nextKey() })) }, breaks: row.breaks.map((b) => ({ ...b, key: nextKey() })) };
  };
  const [rows, setRows] = useState<LineRow[]>(() => (initial?.length ? initial.map(take) : [blank(String(defaultMarginPct))]));
  const box = useRef<HTMLDivElement>(null);
  const [customerId, setCustomerId] = useState("");
  // The customer picked on the same form decides the price list.
  useEffect(() => {
    const sel = box.current?.closest("form")?.querySelector<HTMLSelectElement>('select[name="customerId"]');
    if (!sel) return;
    setCustomerId(sel.value);
    const on = () => setCustomerId(sel.value);
    sel.addEventListener("change", on);
    return () => sel.removeEventListener("change", on);
  }, []);
  const hints: Record<string, PriceHint> = hintsByCustomer ? (hintsByCustomer[customerId] ?? hintsByCustomer[""] ?? {}) : (priceHints ?? {});
  const rates = Object.fromEntries(workCenters.map((w) => [w.id, w.rate]));
  const bought = (it: PickItem) => buyUnit({ uom: it.uom ?? "ea", purchaseUom: it.purchaseUom, purchaseFactor: it.purchaseFactor });
  const stock: StockPick[] = items.filter((i) => i.type === "buy").map((i) => ({ id: i.id, sku: i.sku, name: i.name, uom: i.uom, cost: Number(i.standardCost || i.lastCost || i.avgCost || 0), holds: bought(i).factor, buy: bought(i).converts ? bought(i).uom : null }));
  const update = (key: number, patch: Partial<LineRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const listPrice = (itemId: string, qty: string, from = hints) => {
    const it = items.find((i) => i.id === itemId);
    const fromList = hintPrice(from[itemId], Number(qty || 1));
    if (fromList != null) return String(fromList);
    if (!it) return "";
    // A PO line is written in the unit the part is bought in, so its cost is for one of those.
    if (mode === "po") return String(costPerBuy(it.lastCost || it.standardCost || 0, bought(it).factor) || "");
    return it.salesPrice ? String(it.salesPrice) : "";
  };
  // A new customer, a new price list: prices that came from the list follow it.
  const seen = useRef(customerId);
  useEffect(() => {
    if (seen.current === customerId) return;
    seen.current = customerId;
    setRows((rs) => rs.map((r) => (r.autoPrice && r.itemId ? { ...r, unitPrice: listPrice(r.itemId, r.qty) } : r)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);
  // A made part's cost split for a quantity: material, labour with the setup shared by the run, outside work, overhead.
  const costSplit = (itemId: string, qty: string): Pick<LineRow, "materialCost" | "laborCost" | "outsideCost" | "overheadCost"> => {
    const model = costs?.[itemId];
    const show = (n: number) => (n ? String(n) : "");
    if (model) {
      const c = costAt(model, Number(qty || 1), overheadPct);
      return { materialCost: show(c.material), laborCost: show(c.labor), outsideCost: show(c.outside), overheadCost: show(c.overhead) };
    }
    const it = items.find((i) => i.id === itemId);
    return { materialCost: show(Number(it?.standardCost || it?.lastCost || it?.avgCost || 0)), laborCost: "", outsideCost: "", overheadCost: "" };
  };
  /** The cost model of a quote line: its estimate when it is a new part, else the made part's own. */
  const modelOf = (r: LineRow): CostModel | null => {
    if (mode !== "quote") return null;
    if (!r.itemId) {
      const e = estimateFrom(r.est, stock);
      return hasEstimate(e) ? estimateModel(e, rates) : null;
    }
    return costs?.[r.itemId] ?? null;
  };
  /** A new part's cost split at the line's quantity, from its estimate; null when the costs are typed. */
  const estSplit = (r: LineRow) => (mode === "quote" && !r.itemId ? (() => { const m = modelOf(r); return m ? costAt(m, Number(r.qty || 1), overheadPct) : null; })() : null);
  const pick = (key: number, itemId: string) => {
    const it = items.find((i) => i.id === itemId);
    if (!it) return update(key, { itemId, description: "" });
    const row = rows.find((r) => r.key === key);
    const unitPrice = listPrice(itemId, row?.qty ?? "1");
    if (mode === "quote") {
      update(key, { itemId, description: it.name, ...costSplit(itemId, row?.qty ?? "1"), unitPrice, autoPrice: true, autoCost: true, partNo: "", revision: "" });
    } else if (mode === "order") {
      update(key, { itemId, description: it.name, unitPrice, autoPrice: true });
    } else {
      update(key, { itemId, description: it.name, unitPrice, vendorPartNo: hints[itemId]?.partNo ?? "", autoPrice: true });
    }
  };
  const setQty = (r: LineRow, qty: string) => {
    // A price that came from the list follows the quantity breaks; a typed price stays.
    // Costs from the build-up follow the quantity too: the setup is shared by more or fewer parts.
    update(r.key, {
      qty,
      ...(r.autoPrice && r.itemId ? { unitPrice: listPrice(r.itemId, qty) } : {}),
      ...(mode === "quote" && r.autoCost && r.itemId ? costSplit(r.itemId, qty) : {}),
    });
  };
  const priceOf = (r: LineRow) => {
    if (r.unitPrice) return Number(r.unitPrice);
    if (mode === "quote") {
      const fromEst = estSplit(r);
      if (fromEst) return priceAtMargin(fromEst.total, Number(r.marginPct || 0));
      const cost = Number(r.materialCost || 0) + Number(r.laborCost || 0) + Number(r.outsideCost || 0) + Number(r.overheadCost || 0);
      // Rounded as the server rounds it, so the line and the total match the saved quote to the cent.
      return priceAtMargin(cost, Number(r.marginPct || 0));
    }
    return hintPrice(hints[r.itemId], Number(r.qty || 1)) ?? 0;
  };
  const extOf = (r: LineRow) => round4(Number(r.qty || 0) * priceOf(r) * (1 - Math.min(100, Math.max(0, Number(r.discountPct || 0))) / 100));
  const total = rows.reduce((s, r) => s + extOf(r), 0);
  const cols = 13;

  return (
    <div className="space-y-2" ref={box}>
      <table className="data">
        <thead>
          <tr>
            <th className="w-52">Item</th>
            <th>Description</th>
            {mode === "po" ? <th className="w-28">Vendor p/n</th> : null}
            <th className={`num ${mode === "po" ? "w-28" : "w-20"}`}>Qty</th>
            {mode === "quote" ? (
              <>
                <th className="num w-20">Material</th>
                <th className="num w-20">Labour</th>
                <th className="num w-20">Outside</th>
                <th className="num w-20">Overhead</th>
                <th className="num w-16">Margin %</th>
                <th className="num w-20">Lead d</th>
              </>
            ) : null}
            <th className="num w-24">{mode === "po" ? "Unit cost" : "Unit price"}</th>
            {mode !== "po" ? <th className="num w-16">Disc %</th> : null}
            {mode === "order" ? <th className="w-32">Promised</th> : null}
            {mode === "po" ? <th className="w-32">Need by</th> : null}
            <th className="num w-24">Ext.</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const fixed = estSplit(r);
            const est = mode === "quote" && !r.itemId ? estimateFrom(r.est, stock) : null;
            const model = modelOf(r);
            const h = r.itemId ? histories?.[r.itemId] : undefined;
            const sale = h ? (h.byCustomer[customerId] ?? h.lastSale) : null;
            const job = h?.lastJob;
            const it = r.itemId ? items.find((x) => x.id === r.itemId) : undefined;
            return [
              <tr key={r.key}>
                <td>
                  {mode === "quote" ? (
                    <>
                      <input type="hidden" name={`lines[${i}][id]`} value={r.id} />
                      <input type="hidden" name={`lines[${i}][row]`} value={i} />
                      <input type="hidden" name={`lines[${i}][estimate]`} value={est && hasEstimate(est) ? JSON.stringify(est) : ""} />
                      <input type="hidden" name={`lines[${i}][breaks]`} value={r.breaks.length ? JSON.stringify(r.breaks.filter((b) => Number(b.qty) > 0).map((b) => ({ qty: Number(b.qty), unitPrice: b.unitPrice ? Number(b.unitPrice) : null }))) : ""} />
                    </>
                  ) : null}
                  <select name={`lines[${i}][itemId]`} value={r.itemId} onChange={(e) => pick(r.key, e.target.value)} className={cell} required={mode === "order"}>
                    <option value="">{mode === "quote" ? "New part or a charge" : mode === "po" ? "— non-stock —" : "Select item"}</option>
                    {items.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.sku} · {x.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input name={`lines[${i}][description]`} value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} className={cell} required={!r.itemId} placeholder={r.itemId ? "" : mode === "po" ? "Freight, tooling, outside work…" : mode === "quote" ? "Part name, or the charge" : "Describe the line"} />
                  {mode === "quote" ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                      {r.itemId ? (
                        <span className="text-ink-3">
                          {it?.revision ? `Rev ${it.revision}` : null}
                          {sale ? `${it?.revision ? " · " : ""}last sold ${fmtUnitPrice(sale.unitPrice)} for ${sale.qty}` : null}
                          {job && job.estHours ? ` · last job ${job.actualHours >= job.estHours ? "+" : "−"}${Math.abs(Math.round(((job.actualHours - job.estHours) / job.estHours) * 100))}% on hours` : null}
                        </span>
                      ) : (
                        <>
                          <input name={`lines[${i}][partNo]`} value={r.partNo} onChange={(e) => update(r.key, { partNo: e.target.value })} placeholder="Part no (a new part)" className="w-36 rounded border border-line bg-white px-1.5 py-0.5" aria-label={`Part number, line ${i + 1}`} />
                          <input name={`lines[${i}][revision]`} value={r.revision} onChange={(e) => update(r.key, { revision: e.target.value })} placeholder="Rev" className="w-12 rounded border border-line bg-white px-1.5 py-0.5" aria-label={`Revision, line ${i + 1}`} />
                        </>
                      )}
                      <button type="button" onClick={() => update(r.key, { open: !r.open })} className="ml-auto text-brand hover:underline" aria-expanded={r.open}>
                        {r.itemId ? (r.open ? "Hide quantities" : h ? "Quantities and history" : "More quantities") : r.open ? "Hide the estimate" : fixed ? "Estimate" : "Build the estimate"}
                        {r.breaks.length ? ` (${r.breaks.length + 1} qty)` : ""}
                      </button>
                    </div>
                  ) : null}
                </td>
                {mode === "po" ? (
                  <td>
                    <input name={`lines[${i}][vendorPartNo]`} value={r.vendorPartNo} onChange={(e) => update(r.key, { vendorPartNo: e.target.value })} className={cell} />
                  </td>
                ) : null}
                <td>
                  <input name={`lines[${i}][qty]`} type="number" step="0.0001" min="0" value={r.qty} onChange={(e) => setQty(r, e.target.value)} className={numCell} required aria-label={`Quantity, line ${i + 1}`} />
                  {mode === "po" && it ? (
                    <div className="mt-0.5 whitespace-nowrap text-right text-[11px] leading-tight text-ink-3" data-line-unit>
                      {unitWord(Number(r.qty || 0), bought(it).uom)}
                      {bought(it).converts ? ` = ${qtyWords(Number(r.qty || 0) * bought(it).factor, it.uom)}` : ""}
                    </div>
                  ) : null}
                </td>
                {mode === "quote" ? (
                  <>
                    {([["materialCost", "Material", "material"], ["laborCost", "Labour", "labor"], ["outsideCost", "Outside", "outside"], ["overheadCost", "Overhead", "overhead"]] as const).map(([f, label, part]) => (
                      <td key={f}>
                        <CostInput
                          name={`lines[${i}][${f}]`}
                          label={`${label}, line ${i + 1}`}
                          value={fixed ? String(fixed[part]) : r[f]}
                          fixed={!!fixed}
                          onChange={(v) =>
                            // Overhead is a share of labour: typing the labour sets it, and it can still be typed over.
                            update(r.key, f === "laborCost" && overheadPct ? { laborCost: v, overheadCost: String(round4(((Number(v) || 0) * overheadPct) / 100) || ""), autoCost: false } : { [f]: v, autoCost: false })
                          }
                        />
                      </td>
                    ))}
                    {(["marginPct", "leadTimeDays"] as const).map((f) => (
                      <td key={f}>
                        <input name={`lines[${i}][${f}]`} type="number" step={f === "leadTimeDays" ? "1" : "any"} value={r[f]} onChange={(e) => update(r.key, { [f]: e.target.value })} className={numCell} aria-label={`${f === "marginPct" ? "Margin" : "Lead days"}, line ${i + 1}`} />
                      </td>
                    ))}
                  </>
                ) : null}
                <td>
                  <input
                    name={`lines[${i}][unitPrice]`}
                    type="number"
                    step="0.0001"
                    min="0"
                    value={r.unitPrice}
                    placeholder={mode === "quote" ? priceText(priceOf(r)) : (hintPrice(hints[r.itemId], Number(r.qty || 1)) ?? "price list").toString()}
                    onChange={(e) => update(r.key, { unitPrice: e.target.value, autoPrice: false })}
                    className={priceCell}
                    required={mode === "po" && !r.itemId}
                    aria-label={`Unit price, line ${i + 1}`}
                  />
                </td>
                {mode !== "po" ? (
                  <td>
                    <input name={`lines[${i}][discountPct]`} type="number" step="0.01" min="0" max="100" value={r.discountPct} onChange={(e) => update(r.key, { discountPct: e.target.value })} className={numCell} />
                  </td>
                ) : null}
                {mode === "order" ? (
                  <td>
                    <input name={`lines[${i}][promisedDate]`} type="date" value={r.promisedDate} onChange={(e) => update(r.key, { promisedDate: e.target.value })} className={cell} />
                  </td>
                ) : null}
                {mode === "po" ? (
                  <td>
                    <input name={`lines[${i}][expectedDate]`} type="date" value={r.expectedDate} onChange={(e) => update(r.key, { expectedDate: e.target.value })} className={cell} />
                  </td>
                ) : null}
                <td className="num tabular-nums">{fmtMoney(extOf(r))}</td>
                <td>
                  <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="text-xs text-ink-3 hover:text-bad" aria-label="Remove line">
                    ✕
                  </button>
                </td>
              </tr>,
              mode === "quote" ? (
                // Kept in the page when closed, so a drawing chosen on it still goes with the form.
                <tr key={`${r.key}-panel`} className={r.open ? "" : "hidden"}>
                  <td colSpan={cols} className="pt-0">
                    <EstimatePanel
                      index={i}
                      newPart={!r.itemId}
                      draft={r.est}
                      onDraft={(d) => update(r.key, { est: d })}
                      breaks={r.breaks}
                      onBreaks={(b) => update(r.key, { breaks: b })}
                      model={model}
                      qty={Number(r.qty || 0)}
                      marginPct={Number(r.marginPct || 0)}
                      overheadPct={overheadPct}
                      linePrice={priceOf(r)}
                      stock={stock}
                      workCenters={workCenters}
                      vendors={vendors}
                      history={h}
                      customerId={customerId}
                    />
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => setRows((rs) => [...rs, blank(String(defaultMarginPct))])} className="text-sm text-brand hover:underline">
          + Add line
        </button>
        <div className="text-sm">
          {mode === "quote" && overheadPct ? <span className="mr-4 text-xs text-ink-3">Overhead {overheadPct}% of labour</span> : null}
          Lines <strong className="tabular-nums">{fmtMoney(total)}</strong>
        </div>
      </div>
    </div>
  );
}
