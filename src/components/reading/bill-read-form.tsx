"use client";

import { useMemo, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select, Textarea } from "@/components/ui/fields";
import { confirmBillReadAction } from "@/modules/reading/actions";
import { normalizeCode, similarity } from "@/lib/similar";
import type { BillPo, BillPoLine, ReadDoc } from "@/modules/reading/types";
import type { BillProposal } from "@/modules/reading/match";

type Row = { key: number; i: number | null; part: string | null; docAmount: number | null; description: string; poLineId: string; qty: string; unitCost: string; how: string | null };

const num = (s: string | number | null | undefined) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const money4 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
const q = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const HOW: Record<string, string> = { part: "matched by their part number", sku: "matched by our SKU", name: "matched by the words" };

/** How well a line on the bill fits a PO line; the same order of evidence as the server's match. */
function fit(r: Row, l: BillPoLine): { score: number; how: string | null } {
  const part = normalizeCode(r.part);
  if (part && part === normalizeCode(l.part)) return { score: 100, how: "part" };
  if (part && part === normalizeCode(l.code)) return { score: 90, how: "sku" };
  const words = similarity(r.description, l.description);
  return words >= 0.55 ? { score: 40 + words * 40, how: "name" } : { score: 0, how: null };
}

function rematch(rows: Row[], po: BillPo | undefined): Row[] {
  if (!po) return rows.map((r) => ({ ...r, poLineId: "", how: null }));
  const pairs: { key: number; id: string; score: number; how: string | null }[] = [];
  for (const r of rows) for (const l of po.lines) {
    const f = fit(r, l);
    if (f.score >= 50) pairs.push({ key: r.key, id: l.id, ...f });
  }
  pairs.sort((a, b) => b.score - a.score);
  const taken = new Map<number, (typeof pairs)[number]>();
  const used = new Set<string>();
  for (const p of pairs) {
    if (taken.has(p.key) || used.has(p.id)) continue;
    taken.set(p.key, p);
    used.add(p.id);
  }
  return rows.map((r) => ({ ...r, poLineId: taken.get(r.key)?.id ?? "", how: taken.get(r.key)?.how ?? null }));
}

let seq = 1000;

/**
 * The bill as read, beside what it matched: the vendor, the PO, each line
 * against a PO line. Everything can be changed; nothing is recorded until
 * "Record the bill".
 */
export function BillReadForm({
  readId,
  doc,
  proposal,
  vendors,
  pos,
  today,
  canRecord,
}: {
  readId: string;
  doc: ReadDoc;
  proposal: BillProposal;
  vendors: { id: string; name: string }[];
  pos: BillPo[];
  today: string;
  canRecord: boolean;
}) {
  const unsure = useMemo(() => new Set(doc.unsure), [doc.unsure]);
  const flag = (field: string) => (unsure.has(field) ? "border-warn bg-warn-soft/50" : "");
  const flagTitle = (field: string) => (unsure.has(field) ? "The reader was not sure of this: check it against the document." : undefined);

  // What the reader matched, as far as it is still open: a PO billed since then drops out.
  const proposed = pos.find((p) => p.id === proposal.poId);
  const stillOpen = (id: string | null | undefined) => (id && proposed?.lines.some((l) => l.id === id) ? id : "");
  const initial: Row[] = doc.lines.length
    ? doc.lines.map((dl, i) => {
        const p = proposal.lines[i];
        return { key: i + 1, i, part: dl.partNo, docAmount: dl.amount, description: dl.description ?? "", poLineId: stillOpen(p?.poLineId), qty: String(p?.qty ?? dl.qty ?? ""), unitCost: String(p?.unitCost ?? dl.unitPrice ?? ""), how: p?.how ?? null };
      })
    : [{ key: 1, i: null, part: null, docAmount: null, description: "", poLineId: "", qty: "1", unitCost: "", how: null }];
  const [vendorId, setVendorId] = useState(proposal.vendorId ?? "");
  const [poId, setPoId] = useState(proposed?.id ?? "");
  const [rows, setRows] = useState<Row[]>(initial);
  const [tax, setTax] = useState(doc.tax ? String(doc.tax) : "");
  const [freight, setFreight] = useState(doc.freight ? String(doc.freight) : "");

  const vendorPos = pos.filter((p) => p.vendorId === vendorId);
  const po = pos.find((p) => p.id === poId);

  const pickPo = (id: string, from: Row[] = rows) => {
    setPoId(id);
    if (id && id === proposal.poId) {
      // Back to what the reader matched.
      setRows(from.map((r) => (r.i !== null ? { ...r, poLineId: stillOpen(proposal.lines[r.i]?.poLineId), how: proposal.lines[r.i]?.how ?? null } : { ...r, poLineId: "", how: null })));
    } else setRows(rematch(from, pos.find((p) => p.id === id)));
  };
  const pickVendor = (id: string) => {
    setVendorId(id);
    if (id === proposal.vendorId && proposal.poId) return pickPo(proposal.poId);
    // The vendor's PO that fits the most lines, if any does.
    const mine = pos.filter((p) => p.vendorId === id);
    let best: { id: string; score: number } | null = null;
    for (const p of mine) {
      const score = rows.reduce((s, r) => s + Math.max(0, ...p.lines.map((l) => fit(r, l).score)), 0);
      if (score > 0 && (!best || score > best.score)) best = { id: p.id, score };
    }
    pickPo(best?.id ?? "");
  };
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const lineSum = rows.reduce((s, r) => s + num(r.qty) * num(r.unitCost), 0);
  const total = lineSum + num(tax) + num(freight);
  const diff = doc.total !== null ? total - doc.total : 0;
  const unmatched = po ? po.lines.filter((l) => !rows.some((r) => r.poLineId === l.id)) : [];
  const anyExpense = !po || rows.some((r) => !r.poLineId && num(r.qty) > 0);

  const notesFor = (r: Row): { text: string; tone: "bad" | "warn" | "info" }[] => {
    const out: { text: string; tone: "bad" | "warn" | "info" }[] = [];
    const qty = num(r.qty);
    const cost = num(r.unitCost);
    if (r.docAmount !== null && qty && Math.abs(qty * cost - r.docAmount) > 0.011) out.push({ text: `The bill shows ${money(r.docAmount)} for this line; ${q(qty)} at ${money4(cost)} is ${money(qty * cost)}.`, tone: "warn" });
    if (!po) return out;
    const l = po.lines.find((x) => x.id === r.poLineId);
    if (!l) {
      if (qty > 0) out.push({ text: `Not on ${po.number}: recorded as an expense, unless you pick its line.`, tone: "info" });
      return out;
    }
    if (qty > l.open + 1e-6) out.push({ text: `Billed for ${q(qty)}; ${q(l.open)} ${l.item ? "received and not billed yet" : "ordered and not billed yet"}. Receive the rest first, or bill ${q(l.open)}.`, tone: "bad" });
    else if (qty < l.open - 1e-6 && qty > 0) out.push({ text: `${q(qty)} of the ${q(l.open)} ${l.item ? "received" : "ordered"}; the rest stays open for a later bill.`, tone: "info" });
    const d = cost - l.unitCost;
    if (Math.abs(d) > 0.00005) out.push({ text: `${money4(cost)} each against ${money4(l.unitCost)} on the PO: ${d > 0 ? "+" : "-"}${money(Math.abs(d * qty))} in all.`, tone: "warn" });
    return out;
  };

  return (
    <ActionForm action={confirmBillReadAction} className="space-y-4" keep="accountant">
      <input type="hidden" name="readId" value={readId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Vendor" hint={vendorId && vendorId === proposal.vendorId && !proposal.vendorSure ? "Matched by a similar name: check it." : undefined}>
          <Select name="vendorId" value={vendorId} onChange={(e) => pickVendor(e.target.value)} required className={vendorId ? "" : "border-warn bg-warn-soft/50"}>
            <option value="">{doc.partyName ? `Pick the vendor (the bill says ${doc.partyName})` : "Pick the vendor"}</option>
            {vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Purchase order" hint={po ? (po.id === proposal.poId && !proposal.poSure ? "Picked by its lines: the bill quotes no PO number we have." : undefined) : vendorId ? "With no PO, the bill is recorded as an expense." : undefined}>
          <Select name="poId" value={poId} onChange={(e) => pickPo(e.target.value)} className={flag("poNumber")} title={flagTitle("poNumber")}>
            <option value="">No PO: an expense bill</option>
            {vendorPos.map((p) => (
              <option key={p.id} value={p.id}>
                {p.number} · ordered {p.orderDate} · {p.lines.length} {p.lines.length === 1 ? "line" : "lines"} open
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Their invoice number">
          <Input name="vendorRef" defaultValue={doc.number ?? ""} className={flag("number")} title={flagTitle("number")} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Bill date">
            <Input name="billDate" type="date" required defaultValue={doc.date ?? today} className={flag("date")} title={flagTitle("date")} />
          </Field>
          <Field label="Due" hint="Blank: the vendor's terms">
            <Input name="dueDate" type="date" defaultValue={doc.dueDate ?? ""} className={flag("dueDate")} title={flagTitle("dueDate")} />
          </Field>
        </div>
      </div>

      <div>
        <div className="hidden grid-cols-[minmax(0,1fr)_6rem_7rem_6rem] gap-2 px-3 pb-1 text-xs font-medium uppercase tracking-wide text-ink-3 sm:grid">
          <span>{po ? `Line on ${po.number}` : "Line"}</span>
          <span className="text-right">Qty</span>
          <span className="text-right">Unit cost</span>
          <span className="text-right">Amount</span>
        </div>
        <ul className="space-y-2">
          {rows.map((r, idx) => {
            const notes = notesFor(r);
            const taken = new Set(rows.filter((x) => x.key !== r.key).map((x) => x.poLineId));
            return (
              <li key={r.key} className="rounded border border-line px-3 py-2">
                <div className="flex items-start gap-2">
                  <Input name={`lines[${idx}][description]`} value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} placeholder="What it is for" aria-label="What it is for" className={r.i !== null ? flag(`lines.${r.i}.description`) : ""} />
                  <button type="button" aria-label="Take this line off" title="Take this line off" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="px-1 pt-1.5 text-ink-3 hover:text-bad">
                    ×
                  </button>
                </div>
                {r.part || (r.poLineId && r.how) ? (
                  <div className="mt-0.5 text-xs text-ink-3">
                    {r.part ? `Their part ${r.part}` : ""}
                    {r.part && r.poLineId && r.how ? " · " : ""}
                    {r.poLineId && r.how ? HOW[r.how] : ""}
                  </div>
                ) : null}
                <div className="mt-2 grid grid-cols-[minmax(0,1fr)_6rem_7rem_6rem] items-center gap-2">
                  {po ? (
                    <Select name={`lines[${idx}][poLineId]`} aria-label={`Line on ${po.number}`} value={r.poLineId} onChange={(e) => update(r.key, { poLineId: e.target.value, how: null })} className={r.poLineId ? "" : "text-ink-3"}>
                      <option value="">Not on the PO: an expense</option>
                      {po.lines.map((l) => (
                        <option key={l.id} value={l.id} disabled={taken.has(l.id)}>
                          {l.lineNo}. {l.code ? `${l.code} · ` : ""}
                          {l.description} · {q(l.open)} open at {money4(l.unitCost)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <span className="text-xs text-ink-3">An expense</span>
                  )}
                  <Input name={`lines[${idx}][qty]`} aria-label="Qty" type="number" step="0.0001" min="0" value={r.qty} onChange={(e) => update(r.key, { qty: e.target.value })} className={`text-right ${r.i !== null ? flag(`lines.${r.i}.qty`) : ""}`} title={r.i !== null ? flagTitle(`lines.${r.i}.qty`) : undefined} />
                  <Input name={`lines[${idx}][unitCost]`} aria-label="Unit cost" type="number" step="0.0001" min="0" value={r.unitCost} onChange={(e) => update(r.key, { unitCost: e.target.value })} className={`text-right ${r.i !== null ? flag(`lines.${r.i}.unitPrice`) : ""}`} title={r.i !== null ? flagTitle(`lines.${r.i}.unitPrice`) : undefined} />
                  <span className="text-right text-sm tabular-nums">{money(num(r.qty) * num(r.unitCost))}</span>
                </div>
                {notes.map((n) => (
                  <div key={n.text} className={`mt-1 text-xs ${n.tone === "bad" ? "text-bad" : n.tone === "warn" ? "text-warn" : "text-ink-3"}`}>
                    {n.text}
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2 text-sm">
          <button type="button" className="text-brand hover:underline" onClick={() => setRows((rs) => [...rs, { key: seq++, i: null, part: null, docAmount: null, description: "", poLineId: "", qty: "1", unitCost: "", how: null }])}>
            + Add a line
          </button>
          {unmatched.length ? (
            <div className="rounded border border-line bg-paper px-3 py-2">
              <div className="text-xs font-medium text-ink-2">Open on {po!.number} and not on this bill: they stay open for a later bill.</div>
              <ul className="mt-1 space-y-0.5">
                {unmatched.map((l) => (
                  <li key={l.id} className="text-xs text-ink-2">
                    {l.lineNo}. {l.description}: {q(l.open)} open{" "}
                    <button type="button" className="ml-1 text-brand hover:underline" onClick={() => setRows((rs) => [...rs, { key: seq++, i: null, part: null, docAmount: null, description: l.description, poLineId: l.id, qty: String(l.open), unitCost: String(l.unitCost), how: null }])}>
                      Add it
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="w-full max-w-xs space-y-1.5 text-sm">
          <div className="flex justify-between">
            <span className="text-ink-2">Lines</span>
            <span className="tabular-nums">{money(lineSum)}</span>
          </div>
          <label className="flex items-center justify-between gap-2">
            <span className="text-ink-2">Sales tax</span>
            <span className="w-28">
              <Input name="tax" type="number" step="0.01" min="0" value={tax} onChange={(e) => setTax(e.target.value)} className={`text-right ${flag("tax")}`} title={flagTitle("tax")} />
            </span>
          </label>
          <label className="flex items-center justify-between gap-2">
            <span className="text-ink-2">Freight</span>
            <span className="w-28">
              <Input name="freight" type="number" step="0.01" min="0" value={freight} onChange={(e) => setFreight(e.target.value)} className={`text-right ${flag("freight")}`} title={flagTitle("freight")} />
            </span>
          </label>
          <div className="flex justify-between border-t border-line pt-1.5 font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{money(total)}</span>
          </div>
          {doc.total !== null ? (
            <div className={`text-right text-xs ${Math.abs(diff) > 0.011 ? "text-warn" : "text-good"} ${flag("total")}`}>
              {Math.abs(diff) > 0.011 ? `The bill says ${money(doc.total)}: ${money(Math.abs(diff))} ${diff > 0 ? "more here" : "less here"}. Check the lines, tax and freight.` : `Matches the bill's total of ${money(doc.total)}.`}
            </div>
          ) : null}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {anyExpense ? (
          <Field label={po ? "Account for lines not on the PO" : "Expense account"}>
            <Select name="expenseSubtype" defaultValue="operating_expense">
              <option value="operating_expense">Operating expenses</option>
              <option value="cogs">Cost of goods sold</option>
              <option value="fixed_assets">Machinery and equipment (capitalise)</option>
              <option value="scrap_expense">Scrap</option>
              <option value="other">Other</option>
            </Select>
          </Field>
        ) : null}
        <Field label="Notes on the bill">
          <Textarea name="notes" rows={2} className="min-h-0" />
        </Field>
      </div>
      {canRecord ? (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton>Record the bill</SubmitButton>
          <span className="text-xs text-ink-3">It is recorded as you leave it here, with the document attached.</span>
        </div>
      ) : (
        <p className="text-sm text-ink-2">Recording a bill is for the owner or the accountant. This one waits for them under Vendor bills.</p>
      )}
    </ActionForm>
  );
}
