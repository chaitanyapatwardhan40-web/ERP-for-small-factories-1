import { Card } from "@/components/ui/page";
import { fmtMoney, fmtQty } from "@/lib/money";
import type { Margin, OrderLineMargin } from "@/modules/reports/margin";

const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);

/**
 * Did we make money on this: price against estimated and actual cost by part,
 * the margin, and the difference said in one line.
 */
export function MarginCard({ m, title = "Did we make money", lines, note }: { m: Margin; title?: string; lines?: OrderLineMargin[]; note?: string }) {
  const parts: [string, keyof Margin["estimate"]][] = [
    ["Material", "material"],
    ["Labour", "labor"],
    ["Outside work", "outside"],
    ["Overhead", "overhead"],
  ];
  const tone = m.marginPct === null ? "" : m.marginPct < 0 ? "text-bad" : m.marginPct < 15 ? "text-warn" : "text-good";
  return (
    <Card title={title} padded={false}>
      <div className="grid grid-cols-3 gap-px border-b border-line bg-line">
        <div className="bg-white px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-ink-3">Price</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">{fmtMoney(m.price)}</div>
        </div>
        <div className="bg-white px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-ink-3">{m.actual ? "Cost" : "Estimated cost"}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">{fmtMoney(m.cost)}</div>
          {m.actual ? <div className="text-xs text-ink-3">{fmtMoney(m.estimate.total)} estimated</div> : null}
        </div>
        <div className="bg-white px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-ink-3">Margin</div>
          <div className={`mt-1 text-xl font-semibold tabular-nums ${tone}`}>
            {fmtMoney(m.margin)} <span className="text-sm font-normal">{pct(m.marginPct)}</span>
          </div>
          {m.actual && m.estimatedMarginPct !== null ? <div className="text-xs text-ink-3">{pct(m.estimatedMarginPct)} when quoted</div> : null}
        </div>
      </div>
      <p className="px-4 py-2.5 text-sm">{m.explain}</p>
      {m.actual ? (
        <table className="data">
          <thead>
            <tr>
              <th></th>
              <th className="num">Estimated</th>
              <th className="num">Actual</th>
              <th className="num">Over / under</th>
            </tr>
          </thead>
          <tbody>
            {parts
              .filter(([, k]) => m.estimate[k] || m.actual![k])
              .map(([label, k]) => {
                const v = m.variance?.[k] ?? 0;
                return (
                  <tr key={k}>
                    <td>{label}</td>
                    <td className="num">{fmtMoney(m.estimate[k])}</td>
                    <td className="num">{fmtMoney(m.actual![k])}</td>
                    <td className={`num ${v > 0.5 ? "text-bad" : v < -0.5 ? "text-good" : "text-ink-3"}`}>{Math.abs(v) < 0.005 ? "—" : `${v > 0 ? "+" : "−"}${fmtMoney(Math.abs(v))}`}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      ) : null}
      {lines?.length ? (
        <table className="data border-t border-line">
          <thead>
            <tr>
              <th>Line</th>
              <th className="num">Qty</th>
              <th className="num">Price</th>
              <th className="num">Est. each</th>
              <th className="num">Actual each</th>
              <th className="num">Margin</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const cost = l.actual ?? l.estimate;
              const mp = l.price > 0 ? ((l.price - cost) / l.price) * 100 : null;
              return (
                <tr key={l.lineId}>
                  <td>
                    <span className="font-medium">{l.sku}</span> <span className="text-ink-3">{l.description}</span>
                  </td>
                  <td className="num">
                    {fmtQty(l.qty)}
                    {l.shipped && l.shipped < l.qty ? <span className="text-xs text-ink-3"> ({fmtQty(l.shipped)} shipped)</span> : null}
                  </td>
                  <td className="num">{fmtMoney(l.price)}</td>
                  <td className="num">{fmtMoney(l.unitEstimate)}</td>
                  <td className="num">{l.unitActual === null ? <span className="text-ink-3">—</span> : fmtMoney(l.unitActual)}</td>
                  <td className={`num ${mp !== null && mp < 0 ? "text-bad" : ""}`}>{pct(mp === null ? null : Math.round(mp * 10) / 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {note ? <p className="px-4 py-2 text-xs text-ink-3">{note}</p> : null}
    </Card>
  );
}
