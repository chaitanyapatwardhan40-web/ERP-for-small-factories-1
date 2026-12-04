"use client";

import { useMemo, useState } from "react";
import { ActionForm, SubmitButton, type FormAction } from "@/components/ui/form";

type MenuItem = { id: string; sku: string; name: string; category: string | null; salesPrice: number };

/** The day's counts: one quantity per menu item, the money taken, and a running check against the till. */
export function DailySaleForm({ action, menu, taxRatePct, defaultDate, locations }: { action: FormAction; menu: MenuItem[]; taxRatePct: number; defaultDate: string; locations: { id: string; code: string; name: string }[] }) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [tax, setTax] = useState(String(taxRatePct));
  const [tender, setTender] = useState({ cash: "", card: "", other: "" });
  const groups = useMemo(() => {
    const g = new Map<string, MenuItem[]>();
    for (const m of menu) g.set(m.category || "Menu", [...(g.get(m.category || "Menu") ?? []), m]);
    return [...g.entries()];
  }, [menu]);
  const subtotal = menu.reduce((s, m) => s + Number(qty[m.id] || 0) * m.salesPrice, 0);
  const taxAmt = Math.round(subtotal * Number(tax || 0)) / 100;
  const total = Math.round((subtotal + taxAmt) * 100) / 100;
  const taken = Number(tender.cash || 0) + Number(tender.card || 0) + Number(tender.other || 0);
  const diff = Math.round((taken - total) * 100) / 100;
  const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const units = menu.reduce((s, m) => s + Number(qty[m.id] || 0), 0);
  return (
    <ActionForm action={action} className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        {groups.map(([name, list]) => (
          <section key={name} className="rounded-md border border-line bg-white shadow-xs">
            <header className="border-b border-line px-4 py-2.5 text-sm font-semibold">{name}</header>
            <div className="grid gap-x-6 gap-y-2 p-4 sm:grid-cols-2">
              {list.map((m) => (
                <label key={m.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate">{m.name}</span>
                    <span className="text-xs text-ink-3">{money(m.salesPrice)}</span>
                  </span>
                  <input
                    name={`qty[${m.id}]`}
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={qty[m.id] ?? ""}
                    onChange={(e) => setQty((q) => ({ ...q, [m.id]: e.target.value }))}
                    placeholder="0"
                    className="h-9 w-20 rounded border border-line bg-white px-2 text-right text-sm tabular-nums"
                  />
                </label>
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className="h-fit space-y-3 rounded-md border border-line bg-white p-4 shadow-xs lg:sticky lg:top-4">
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-ink-2">Day</span>
          <input name="saleDate" type="date" defaultValue={defaultDate} required className="h-9 w-full rounded border border-line bg-white px-2 text-sm" />
        </label>
        {locations.length > 1 ? (
          <label className="block text-sm">
            <span className="mb-1 block text-xs text-ink-2">Sold from</span>
            <select name="locationId" defaultValue={locations[0]?.id} className="h-9 w-full rounded border border-line bg-white px-2 text-sm">
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 border-t border-line pt-3 text-sm">
          <dt className="text-ink-2">{units} items sold</dt>
          <dd className="tabular-nums">{money(subtotal)}</dd>
          <dt className="flex items-center gap-2 text-ink-2">
            Sales tax
            <input name="taxRatePct" type="number" step="0.01" min="0" value={tax} onChange={(e) => setTax(e.target.value)} className="h-7 w-16 rounded border border-line px-1 text-right text-xs" />%
          </dt>
          <dd className="tabular-nums">{money(taxAmt)}</dd>
          <dt className="font-medium">Should be in the till</dt>
          <dd className="font-semibold tabular-nums">{money(total)}</dd>
        </dl>
        <div className="grid grid-cols-3 gap-2 border-t border-line pt-3">
          {(["cash", "card", "other"] as const).map((k) => (
            <label key={k} className="block text-sm">
              <span className="mb-1 block text-xs capitalize text-ink-2">{k}</span>
              <input name={k} type="number" step="0.01" min="0" value={tender[k]} onChange={(e) => setTender((t) => ({ ...t, [k]: e.target.value }))} placeholder="0.00" className="h-9 w-full rounded border border-line bg-white px-2 text-right text-sm tabular-nums" />
            </label>
          ))}
        </div>
        <p className={`text-sm ${taken === 0 ? "text-ink-3" : diff === 0 ? "text-good" : diff < 0 ? "text-bad" : "text-warn"}`}>
          {taken === 0 ? "Leave the money blank to record the day as taken in full." : diff === 0 ? "The till matches." : diff < 0 ? `Till is short by ${money(-diff)}.` : `Till is over by ${money(diff)}.`}
        </p>
        <textarea name="notes" rows={2} placeholder="Notes: weather, an event, a machine down" className="w-full rounded border border-line bg-white px-2 py-1.5 text-sm" />
        <SubmitButton className="w-full">Post the day</SubmitButton>
        <p className="text-xs text-ink-3">Posts sales, tax and the money taken, and uses up the stock behind what sold.</p>
      </div>
    </ActionForm>
  );
}
