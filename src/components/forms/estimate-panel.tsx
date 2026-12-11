"use client";

import { costAt, type CostModel } from "@/lib/costing";
import { fmtUnitPrice, priceText, round2, round4 } from "@/lib/money";
import { hasEstimate, materialCost, perFromOne, priceAtMargin } from "@/lib/estimate";
import type { PartHistory } from "@/modules/sales/history";
import { estimateFrom, positive as n, type BreakDraft, type EstimateDraft, type MatDraft, type StepDraft, type StockPick, type VendorPick, type WorkCenterPick } from "./estimate-draft";

let seq = 1;
/** A key for a row the editor adds or takes over, unique in this page. */
export const nextKey = () => seq++;

const cell = "w-full rounded border border-line bg-white px-2 py-1 text-sm";
const num = `${cell} text-right tabular-nums`;
const money = (v: number) => round2(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
const hours = (v: number) => `${round4(v).toLocaleString("en-US", { maximumFractionDigits: 2 })} h`;
const day = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "");

/**
 * Under a quote line: the part's drawing, material and steps when it is not in
 * Items yet; the other quantities to price; and, for a repeat part, what it sold
 * for and how its last job ran against its estimate.
 */
export function EstimatePanel({
  index,
  newPart,
  draft,
  onDraft,
  breaks,
  onBreaks,
  model,
  qty,
  marginPct,
  overheadPct,
  linePrice,
  stock,
  workCenters,
  vendors,
  history,
  customerId,
}: {
  index: number;
  newPart: boolean;
  draft: EstimateDraft;
  onDraft: (d: EstimateDraft) => void;
  breaks: BreakDraft[];
  onBreaks: (b: BreakDraft[]) => void;
  model: CostModel | null;
  qty: number;
  marginPct: number;
  overheadPct: number;
  linePrice: number;
  stock: StockPick[];
  workCenters: WorkCenterPick[];
  vendors: VendorPick[];
  history?: PartHistory;
  customerId: string;
}) {
  const setMat = (key: number, patch: Partial<MatDraft>) => onDraft({ ...draft, material: draft.material.map((m) => (m.key === key ? { ...m, ...patch } : m)) });
  const setStep = (key: number, patch: Partial<StepDraft>) => onDraft({ ...draft, steps: draft.steps.map((st) => (st.key === key ? { ...st, ...patch } : st)) });
  const est = estimateFrom(draft, stock);
  const costed = hasEstimate(est);
  const at = (q: number) => (model ? costAt(model, q, overheadPct) : null);
  const priceAt = (q: number, typed: string) => (n(typed) ? n(typed) : model ? priceAtMargin(at(q)!.total, marginPct) : linePrice);
  const sale = history ? (history.byCustomer[customerId] ?? history.lastSale) : null;
  const job = history?.lastJob;
  return (
    <div className="space-y-3 rounded-md border border-line bg-paper p-3 text-sm">
      {newPart ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Drawing</span>
            <input type="file" name={`lines[${index}][drawing]`} accept=".pdf,.png,.jpg,.jpeg,.dxf,.step,.stp,.dwg" className="text-sm" aria-label={`Drawing, line ${index + 1}`} />
            <span className="text-xs text-ink-3">Kept with the line; it goes to the part when the quote is won.</span>
          </div>
          <div>
            <div className="mb-1 font-medium">Material</div>
            {draft.material.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Stock</th>
                    <th className="num w-24">Unit cost</th>
                    <th className="w-16">Unit</th>
                    <th className="num w-24">Per part</th>
                    <th className="num w-24">Parts from one</th>
                    <th className="num w-20">Each</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {draft.material.map((m, mi) => {
                    const it = stock.find((x) => x.id === m.itemId);
                    const row = est.material.find((_, j) => j === draft.material.filter((x) => x.itemId || x.description.trim()).indexOf(m));
                    return (
                      <tr key={m.key}>
                        <td>
                          <div className="flex gap-1">
                            <select value={m.itemId} onChange={(e) => setMat(m.key, { itemId: e.target.value })} className={m.itemId ? cell : "w-36 shrink-0 rounded border border-line bg-white px-2 py-1 text-sm"} aria-label={`Stock ${mi + 1}, line ${index + 1}`}>
                              <option value="">New stock…</option>
                              {stock.map((x) => (
                                <option key={x.id} value={x.id}>
                                  {x.sku} · {x.name}
                                </option>
                              ))}
                            </select>
                            {m.itemId ? null : <input value={m.description} onChange={(e) => setMat(m.key, { description: e.target.value })} placeholder="What it is, e.g. 304 SS round 1.25 in" className="min-w-0 flex-1 rounded border border-line bg-white px-2 py-1 text-sm" aria-label={`New stock ${mi + 1}, line ${index + 1}`} />}
                          </div>
                        </td>
                        <td>{it ? <div className="text-right tabular-nums">{money(it.cost)}</div> : <input inputMode="decimal" value={m.unitCost} onChange={(e) => setMat(m.key, { unitCost: e.target.value })} className={num} aria-label={`Stock cost ${mi + 1}, line ${index + 1}`} />}</td>
                        <td>{it ? <span className="text-ink-3">{it.uom ?? "ea"}</span> : <input value={m.uom} onChange={(e) => setMat(m.key, { uom: e.target.value })} className={cell} aria-label={`Stock unit ${mi + 1}, line ${index + 1}`} />}</td>
                        <td>
                          <input inputMode="decimal" value={m.fromOne ? String(perFromOne(n(m.fromOne), it?.holds ?? 1)) : m.per} onChange={(e) => setMat(m.key, { per: e.target.value, fromOne: "" })} className={num} aria-label={`Per part ${mi + 1}, line ${index + 1}`} />
                        </td>
                        <td>
                          <input inputMode="decimal" value={m.fromOne} onChange={(e) => setMat(m.key, { fromOne: e.target.value })} placeholder="—" className={num} aria-label={`Parts from one ${mi + 1}, line ${index + 1}`} />
                          {it?.buy ? (
                            <div className="mt-0.5 text-right text-[11px] leading-tight text-ink-3">
                              from a {it.buy} of {it.holds} {it.uom}
                            </div>
                          ) : null}
                        </td>
                        <td className="num tabular-nums">{row ? money(materialCost(row)) : "—"}</td>
                        <td>
                          <button type="button" onClick={() => onDraft({ ...draft, material: draft.material.filter((x) => x.key !== m.key) })} className="text-xs text-ink-3 hover:text-bad" aria-label="Remove material">
                            ✕
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
            <button type="button" onClick={() => onDraft({ ...draft, material: [...draft.material, { key: nextKey(), itemId: "", description: "", uom: "ea", unitCost: "", per: "1", fromOne: "" }] })} className="text-brand hover:underline">
              + Material
            </button>
            <span className="ml-2 text-xs text-ink-3">Per part is in the stock&apos;s unit; or say how many parts one bar, sheet or length makes.</span>
          </div>
          <div>
            <div className="mb-1 font-medium">Steps</div>
            {draft.steps.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th className="w-48">Where</th>
                    <th>Step</th>
                    <th className="num w-20">Setup h</th>
                    <th className="num w-24">Run min/part</th>
                    <th className="num w-24">Outside $/part</th>
                    <th className="w-44">Vendor</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {draft.steps.map((st, si) => (
                    <tr key={st.key}>
                      <td>
                        <select
                          value={st.out ? "out" : st.workCenterId}
                          onChange={(e) => {
                            const v = e.target.value;
                            const wc = workCenters.find((w) => w.id === v);
                            const named = !st.name || workCenters.some((w) => w.name === st.name) || st.name === "Outside processing";
                            setStep(st.key, v === "out" ? { out: true, workCenterId: "", name: named ? "Outside processing" : st.name } : { out: false, workCenterId: v, name: named && wc ? wc.name : st.name });
                          }}
                          className={cell}
                          aria-label={`Where, step ${si + 1}, line ${index + 1}`}
                        >
                          <option value="">Work center…</option>
                          {workCenters.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.code} · {w.name} ({money(w.rate)}/h)
                            </option>
                          ))}
                          <option value="out">Outside processing (a vendor)</option>
                        </select>
                      </td>
                      <td>
                        <input value={st.name} onChange={(e) => setStep(st.key, { name: e.target.value })} className={cell} aria-label={`Step ${si + 1}, line ${index + 1}`} />
                      </td>
                      <td>{st.out ? null : <input inputMode="decimal" value={st.setupHours} onChange={(e) => setStep(st.key, { setupHours: e.target.value })} className={num} aria-label={`Setup hours, step ${si + 1}, line ${index + 1}`} />}</td>
                      <td>{st.out ? null : <input inputMode="decimal" value={st.runMinutes} onChange={(e) => setStep(st.key, { runMinutes: e.target.value })} className={num} aria-label={`Run minutes, step ${si + 1}, line ${index + 1}`} />}</td>
                      <td>{st.out ? <input inputMode="decimal" value={st.outsideCost} onChange={(e) => setStep(st.key, { outsideCost: e.target.value })} className={num} aria-label={`Outside cost, step ${si + 1}, line ${index + 1}`} /> : null}</td>
                      <td>
                        {st.out ? (
                          <select value={st.vendorId} onChange={(e) => setStep(st.key, { vendorId: e.target.value })} className={cell} aria-label={`Vendor, step ${si + 1}, line ${index + 1}`}>
                            <option value="">Vendor…</option>
                            {vendors.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.name}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </td>
                      <td>
                        <button type="button" onClick={() => onDraft({ ...draft, steps: draft.steps.filter((x) => x.key !== st.key) })} className="text-xs text-ink-3 hover:text-bad" aria-label="Remove step">
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <button type="button" onClick={() => onDraft({ ...draft, steps: [...draft.steps, { key: nextKey(), out: false, workCenterId: "", name: "", setupHours: "", runMinutes: "", vendorId: "", outsideCost: "" }] })} className="text-brand hover:underline">
              + Step
            </button>
            <span className="ml-2 text-xs text-ink-3">Labour is priced at each work center&apos;s rate; overhead is {overheadPct}% of it.</span>
          </div>
        </>
      ) : null}
      <div>
        <div className="mb-1 font-medium">Quantities</div>
        <table className="data">
          <thead>
            <tr>
              <th className="num w-24">Qty</th>
              <th className="num w-28">Cost each</th>
              <th className="num w-28">Price each</th>
              <th className="num w-28">Ext.</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="num tabular-nums">{qty || "—"}</td>
              <td className="num tabular-nums">{model ? money(at(qty || 1)!.total) : "—"}</td>
              <td className="num tabular-nums">{fmtUnitPrice(linePrice)}</td>
              <td className="num tabular-nums">{money(round4(qty * linePrice))}</td>
              <td className="text-xs text-ink-3">the line</td>
            </tr>
            {breaks.map((b, bi) => {
              const q = n(b.qty);
              const price = q ? priceAt(q, b.unitPrice) : 0;
              return (
                <tr key={b.key}>
                  <td>
                    <input inputMode="numeric" value={b.qty} onChange={(e) => onBreaks(breaks.map((x) => (x.key === b.key ? { ...x, qty: e.target.value } : x)))} className={num} aria-label={`Quantity ${bi + 2}, line ${index + 1}`} />
                  </td>
                  <td className="num tabular-nums">{q && model ? money(at(q)!.total) : "—"}</td>
                  <td>
                    <input inputMode="decimal" value={b.unitPrice} placeholder={q ? priceText(price) : ""} onChange={(e) => onBreaks(breaks.map((x) => (x.key === b.key ? { ...x, unitPrice: e.target.value } : x)))} className={num} aria-label={`Price at quantity ${bi + 2}, line ${index + 1}`} />
                  </td>
                  <td className="num tabular-nums">{q ? money(round4(q * price)) : "—"}</td>
                  <td>
                    <button type="button" onClick={() => onBreaks(breaks.filter((x) => x.key !== b.key))} className="text-xs text-ink-3 hover:text-bad" aria-label="Remove quantity">
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {breaks.length < 4 ? (
          <button type="button" onClick={() => onBreaks([...breaks, { key: nextKey(), qty: "", unitPrice: "" }])} className="text-brand hover:underline">
            + Quantity
          </button>
        ) : null}
        <span className="ml-2 text-xs text-ink-3">{model ? "Each quantity shares the setup among its own run. A blank price is the line's margin." : "A blank price is the line's price."} The customer orders one when the quote is won.</span>
      </div>
      {!newPart && (sale || job) ? (
        <div className="space-y-1 border-t border-line pt-2">
          <div className="font-medium">Last time</div>
          {sale ? (
            <p>
              Sold to {sale.customer} at <strong className="tabular-nums">{money(sale.unitPrice)}</strong> each for {sale.qty} on {sale.number} ({day(sale.date)}).
            </p>
          ) : null}
          {job ? (
            <p>
              {job.number} made {job.qty}: estimated {hours(job.estHours)}, took {hours(job.actualHours)}
              {job.estHours ? <strong className={job.actualHours > job.estHours * 1.05 ? " text-bad" : ""}> ({job.actualHours >= job.estHours ? "+" : "−"}{Math.abs(Math.round(((job.actualHours - job.estHours) / job.estHours) * 100))}%)</strong> : null}.{" "}
              <span className="text-ink-3">{job.steps.filter((x) => x.est || x.actual).map((x) => `${x.name} ${hours(x.est)} → ${hours(x.actual)}`).join(" · ")}</span>
            </p>
          ) : null}
        </div>
      ) : null}
      {newPart && !costed ? <p className="text-xs text-ink-3">Add the material and the steps, and the line&apos;s cost is built from them; or close this and type the costs on the line.</p> : null}
    </div>
  );
}
