"use client";

import { useState } from "react";

type Product = { id: string; sku: string; name: string; description: string | null; uom: string; price: number; category: string | null; available: number | null };

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/** The order page's product list: a quantity per product and the running total. */
export function OrderLines({ products, currency }: { products: Product[]; currency: string }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const fmt = (n: number) => (currency === "USD" ? money(n) : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n));
  const total = products.reduce((s, p) => s + (qty[p.id] ?? 0) * p.price, 0);
  // A heading row wherever the category changes; worked out once, not while rendering.
  const heads = new Set(products.filter((p, i) => p.category && p.category !== products[i - 1]?.category).map((p) => p.id));
  return (
    <div className="rounded border border-line bg-white">
      <table className="data">
        <thead>
          <tr>
            <th>Product</th>
            <th className="num">Price</th>
            <th className="num w-28">Quantity</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => {
            const head = heads.has(p.id);
            return [
              head ? (
                <tr key={`c-${p.id}`}>
                  <td colSpan={3} className="bg-paper text-xs font-medium uppercase tracking-wide text-ink-3">
                    {p.category}
                  </td>
                </tr>
              ) : null,
              <tr key={p.id}>
                <td>
                  <div className="font-medium">{p.name}</div>
                  <div className="text-xs text-ink-3">
                    {p.sku}
                    {p.description ? ` · ${p.description}` : ""}
                    {p.available !== null ? ` · ${p.available > 0 ? `${p.available} ${p.uom} available` : "made or bought to order"}` : ""}
                  </div>
                </td>
                <td className="num">
                  {p.price ? fmt(p.price) : "on quote"}
                  <span className="text-xs text-ink-3"> /{p.uom}</span>
                </td>
                <td className="num">
                  <input
                    name={`qty.${p.id}`}
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    aria-label={`Quantity of ${p.name}`}
                    className="h-8 w-24 rounded border border-line px-2 text-right"
                    onChange={(e) => setQty((q) => ({ ...q, [p.id]: Math.max(0, Number(e.target.value) || 0) }))}
                  />
                </td>
              </tr>,
            ];
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2} className="text-right font-medium">
              Total before shipping and tax
            </td>
            <td className="num font-semibold">{fmt(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
