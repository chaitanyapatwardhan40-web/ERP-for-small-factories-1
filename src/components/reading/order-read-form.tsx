"use client";

import { useMemo, useState } from "react";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select, Textarea } from "@/components/ui/fields";
import { confirmOrderReadAction } from "@/modules/reading/actions";
import type { ReadDoc } from "@/modules/reading/types";
import type { OrderProposal } from "@/modules/reading/match";

type Item = { id: string; sku: string; name: string; salesPrice: number };
type Row = { key: number; i: number | null; part: string | null; read: string; itemId: string; how: string | null; qty: string; unitPrice: string; ourPrice: number | null; promisedDate: string; docAmount: number | null };

const num = (s: string | number | null | undefined) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const money4 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
const HOW: Record<string, string> = { sku: "matched by our SKU", barcode: "matched by the barcode", history: "what they ordered before under this name", name: "matched by the words" };

let seq = 1000;

/**
 * The customer's PO as read, beside what it matched: the customer and a
 * product for each line. It becomes a draft order, which is confirmed on the
 * order's own page as usual.
 */
export function OrderReadForm({
  readId,
  doc,
  proposal,
  customers,
  items,
  fixedCustomer,
  draftNumber,
  today,
  canRecord,
}: {
  readId: string;
  doc: ReadDoc;
  proposal: OrderProposal;
  customers: { id: string; name: string }[];
  items: Item[];
  /** A PO sent through the portal: the customer is the one who sent it. */
  fixedCustomer: { id: string; name: string } | null;
  draftNumber: string | null;
  today: string;
  canRecord: boolean;
}) {
  const unsure = useMemo(() => new Set(doc.unsure), [doc.unsure]);
  const flag = (field: string) => (unsure.has(field) ? "border-warn bg-warn-soft/50" : "");
  const flagTitle = (field: string) => (unsure.has(field) ? "The reader was not sure of this: check it against the document." : undefined);
  const [customerId, setCustomerId] = useState(fixedCustomer?.id ?? proposal.customerId ?? "");
  const [rows, setRows] = useState<Row[]>(
    doc.lines.length
      ? doc.lines.map((dl, i) => {
          const p = proposal.lines[i];
          return {
            key: i + 1,
            i,
            part: dl.partNo,
            read: dl.description ?? "",
            itemId: p?.itemId ?? "",
            how: p?.how ?? null,
            qty: String(p?.qty ?? dl.qty ?? 1),
            unitPrice: p?.price != null ? String(p.price) : p?.ourPrice != null ? String(p.ourPrice) : "",
            ourPrice: p?.ourPrice ?? null,
            promisedDate: p?.neededBy ?? "",
            docAmount: dl.amount,
          };
        })
      : [{ key: 1, i: null, part: null, read: "", itemId: "", how: null, qty: "1", unitPrice: "", ourPrice: null, promisedDate: doc.neededBy ?? "", docAmount: null }],
  );
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const pickItem = (r: Row, itemId: string) => {
    const it = items.find((x) => x.id === itemId);
    // The proposal's price is for the item it matched; another item starts from its list price.
    const p = r.i !== null ? proposal.lines[r.i] : null;
    const ours = p && p.itemId === itemId ? p.ourPrice : it ? it.salesPrice : null;
    update(r.key, { itemId, how: null, ourPrice: ours, unitPrice: r.unitPrice || (ours != null ? String(ours) : "") });
  };
  const sum = rows.reduce((s, r) => s + num(r.qty) * num(r.unitPrice), 0);
  const docSum = doc.subtotal ?? doc.total;

  const notesFor = (r: Row): { text: string; tone: "bad" | "warn" | "info" }[] => {
    const out: { text: string; tone: "bad" | "warn" | "info" }[] = [];
    if (!r.itemId) out.push({ text: "No product matched: pick one.", tone: "bad" });
    else if (r.i !== null && proposal.lines[r.i]?.itemId === r.itemId) {
      for (const n of proposal.lines[r.i].notes) if (/words only/.test(n)) out.push({ text: n, tone: "warn" });
    }
    if (r.i !== null && doc.lines[r.i]?.qty === null) out.push({ text: "No quantity on the PO line.", tone: "warn" });
    const price = num(r.unitPrice);
    if (r.unitPrice !== "" && r.ourPrice !== null && Math.abs(price - r.ourPrice) > Math.max(0.005, r.ourPrice * 0.005))
      out.push({ text: `Their price ${money4(price)}; ours ${money4(r.ourPrice)} (${price < r.ourPrice ? "-" : "+"}${money(Math.abs(price - r.ourPrice) * num(r.qty))} on the line).`, tone: "warn" });
    if (r.docAmount !== null && num(r.qty) && Math.abs(num(r.qty) * price - r.docAmount) > 0.011) out.push({ text: `The PO shows ${money(r.docAmount)} for this line.`, tone: "warn" });
    return out;
  };

  return (
    <ActionForm action={confirmOrderReadAction} className="space-y-4">
      <input type="hidden" name="readId" value={readId} />
      <div className="grid gap-3 sm:grid-cols-2">
        {fixedCustomer ? (
          <Field label="Customer" hint="Sent through the customer portal.">
            <input type="hidden" name="customerId" value={fixedCustomer.id} />
            <Input value={fixedCustomer.name} readOnly disabled />
          </Field>
        ) : (
          <Field label="Customer" hint={customerId && customerId === proposal.customerId && !proposal.customerSure ? "Matched by a similar name: check it." : undefined}>
            <Select name="customerId" value={customerId} onChange={(e) => setCustomerId(e.target.value)} required className={customerId ? "" : "border-warn bg-warn-soft/50"}>
              <option value="">{doc.partyName ? `Pick the customer (the PO says ${doc.partyName})` : "Pick the customer"}</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Their PO number">
          <Input name="customerPo" defaultValue={doc.number ?? ""} className={flag("number")} title={flagTitle("number")} />
        </Field>
        <Field label="Order date">
          <Input name="orderDate" type="date" required defaultValue={doc.date ?? today} className={flag("date")} title={flagTitle("date")} />
        </Field>
        <Field label="They need it by">
          <Input name="requestedDate" type="date" defaultValue={doc.neededBy ?? ""} className={flag("neededBy")} title={flagTitle("neededBy")} />
        </Field>
      </div>

      <div>
        <div className="hidden grid-cols-[6rem_7rem_9rem_minmax(0,1fr)] gap-2 px-3 pb-1 text-xs font-medium uppercase tracking-wide text-ink-3 sm:grid">
          <span className="text-right">Qty</span>
          <span className="text-right">Unit price</span>
          <span>Promise by</span>
          <span className="text-right">Amount</span>
        </div>
        <ul className="space-y-2">
          {rows.map((r, idx) => (
            <li key={r.key} className="rounded border border-line px-3 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 pt-0.5 text-sm">
                  <span className={r.i !== null ? flag(`lines.${r.i}.description`) : ""}>{r.read ? `On the PO: ${r.read}` : <span className="text-ink-3">A line added here</span>}</span>
                  {r.part ? <span className="ml-2 text-xs text-ink-3">their part {r.part}</span> : null}
                </div>
                <button type="button" aria-label="Take this line off" title="Take this line off" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="px-1 text-ink-3 hover:text-bad">
                  ×
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <Select name={`lines[${idx}][itemId]`} aria-label="Our product" value={r.itemId} onChange={(e) => pickItem(r, e.target.value)} className={r.itemId ? "" : "border-warn bg-warn-soft/50"}>
                  <option value="">Pick the product</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} · {it.name}
                    </option>
                  ))}
                </Select>
                {r.itemId && r.how ? <span className="shrink-0 text-xs text-ink-3">{HOW[r.how]}</span> : null}
              </div>
              <div className="mt-2 grid grid-cols-[6rem_7rem_9rem_minmax(0,1fr)] items-center gap-2">
                <Input name={`lines[${idx}][qty]`} aria-label="Qty" type="number" step="0.0001" min="0" value={r.qty} onChange={(e) => update(r.key, { qty: e.target.value })} className={`text-right ${r.i !== null ? flag(`lines.${r.i}.qty`) : ""}`} title={r.i !== null ? flagTitle(`lines.${r.i}.qty`) : undefined} />
                <Input name={`lines[${idx}][unitPrice]`} aria-label="Unit price" type="number" step="0.0001" min="0" value={r.unitPrice} placeholder={r.ourPrice !== null ? String(r.ourPrice) : "price list"} onChange={(e) => update(r.key, { unitPrice: e.target.value })} className={`text-right ${r.i !== null ? flag(`lines.${r.i}.unitPrice`) : ""}`} title={r.i !== null ? flagTitle(`lines.${r.i}.unitPrice`) : undefined} />
                <Input name={`lines[${idx}][promisedDate]`} aria-label="Promise by" type="date" value={r.promisedDate} onChange={(e) => update(r.key, { promisedDate: e.target.value })} />
                <span className="text-right text-sm tabular-nums">{money(num(r.qty) * num(r.unitPrice || r.ourPrice))}</span>
              </div>
              {notesFor(r).map((n) => (
                <div key={n.text} className={`mt-1 text-xs ${n.tone === "bad" ? "text-bad" : n.tone === "warn" ? "text-warn" : "text-ink-3"}`}>
                  {n.text}
                  {/^Their price/.test(n.text) && r.ourPrice !== null ? (
                    <button type="button" className="ml-1 text-brand hover:underline" onClick={() => update(r.key, { unitPrice: String(r.ourPrice) })}>
                      Use ours
                    </button>
                  ) : null}
                </div>
              ))}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-4 text-sm">
        <button type="button" className="text-brand hover:underline" onClick={() => setRows((rs) => [...rs, { key: seq++, i: null, part: null, read: "", itemId: "", how: null, qty: "1", unitPrice: "", ourPrice: null, promisedDate: doc.neededBy ?? "", docAmount: null }])}>
          + Add a line
        </button>
        <div className="w-full max-w-xs space-y-1">
          <div className="flex justify-between font-semibold">
            <span>Lines</span>
            <span className="tabular-nums">{money(sum)}</span>
          </div>
          {docSum !== null ? (
            <div className={`text-right text-xs ${Math.abs(sum - docSum) > 0.011 ? "text-warn" : "text-good"}`}>
              {Math.abs(sum - docSum) > 0.011 ? `The PO comes to ${money(docSum)}: ${money(Math.abs(sum - docSum))} ${sum > docSum ? "more here" : "less here"}.` : `Matches the PO's ${doc.subtotal !== null ? "subtotal" : "total"} of ${money(docSum)}.`}
            </div>
          ) : null}
        </div>
      </div>
      <Field label="Notes for the customer" hint="Printed on the acknowledgement. The PO's own notes and ship-to go into the order's internal notes.">
        <Textarea name="notes" rows={2} className="min-h-0" />
      </Field>
      {canRecord ? (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton>{draftNumber ? `Fill in ${draftNumber}` : "Make the draft order"}</SubmitButton>
          <span className="text-xs text-ink-3">A draft: you confirm it on the order, as with any other.</span>
        </div>
      ) : (
        <p className="text-sm text-ink-2">Making orders is for the owner and the office.</p>
      )}
    </ActionForm>
  );
}
