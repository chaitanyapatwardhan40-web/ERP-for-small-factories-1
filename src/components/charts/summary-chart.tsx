"use client";

import { useEffect, useRef, useState } from "react";
import Link from "@/components/ui/link";
import type { Summary } from "@/modules/reports/summary";
import { figure, figureShort } from "@/lib/figures";

/**
 * A number question drawn: ranked bars for customers, products, vendors and
 * the like, columns for months and weeks. One measure, so one colour and no
 * legend; the numbers are always there as text beside or under the marks.
 */
const value = figure;
const compact = figureShort;
/** 1, 2 or 5 times a power of ten, at or above the largest value. */
function niceMax(n: number) {
  if (n <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((v) => v >= n)!;
}

export function SummaryChart({ summary, compactRows = false }: { summary: Summary; compactRows?: boolean }) {
  const time = summary.spec.by === "month" || summary.spec.by === "week";
  return time ? <Columns summary={summary} /> : <Bars summary={summary} compactRows={compactRows} />;
}

/** Ranked bars in a table: name, bar, amount. The table is the chart's text twin. */
function Bars({ summary, compactRows }: { summary: Summary; compactRows: boolean }) {
  const max = Math.max(1, ...summary.rows.map((r) => r.value), summary.other?.value ?? 0);
  const row = "py-1";
  if (!summary.rows.length) return <p className="text-sm text-ink-3">Nothing in this period.</p>;
  return (
    <table className="w-full table-fixed text-sm">
      <caption className="sr-only">{summary.title}</caption>
      <tbody>
        {summary.rows.map((r) => (
          <tr key={r.key}>
            <th scope="row" className={`${row} w-[38%] truncate pr-3 text-left font-normal`} title={r.label}>
              {r.href ? (
                <Link href={r.href} className="text-brand hover:underline">
                  {r.label}
                </Link>
              ) : (
                r.label
              )}
            </th>
            <td className={row} aria-hidden>
              <div className="h-2 rounded-r-[4px] bg-brand" style={{ width: `${Math.max(0, (r.value / max) * 100)}%` }} />
            </td>
            <td className={`${row} w-28 pl-3 text-right tabular-nums`}>{value(r.value, summary.unit)}</td>
          </tr>
        ))}
        {summary.other ? (
          <tr>
            <th scope="row" className={`${row} truncate pr-3 text-left font-normal text-ink-2`}>
              Everything else ({summary.other.names})
            </th>
            <td className={row} aria-hidden>
              <div className="h-2 rounded-r-[4px] bg-ink-3" style={{ width: `${Math.max(0, (summary.other.value / max) * 100)}%` }} />
            </td>
            <td className={`${row} pl-3 text-right tabular-nums`}>{value(summary.other.value, summary.unit)}</td>
          </tr>
        ) : null}
      </tbody>
      {compactRows ? null : (
        <tfoot>
          <tr className="border-t border-line">
            <th scope="row" className="pt-1.5 text-left font-medium">
              Total
            </th>
            <td />
            <td className="pt-1.5 pl-3 text-right font-medium tabular-nums">{value(summary.total, summary.unit)}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

const H = 190;
const PAD = { top: 18, right: 8, bottom: 24, left: 44 };

/** Columns for months or weeks, with a readout on hover or focus and the latest value on its cap. */
function Columns({ summary }: { summary: Summary }) {
  const [active, setActive] = useState<number | null>(null);
  // Laid out in real pixels, so the text stays the same size however wide the card is.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rows = summary.rows;
  const top = niceMax(Math.max(0, ...rows.map((r) => r.value)));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / Math.max(1, rows.length);
  const bar = Math.min(24, slot * 0.6);
  const y = (v: number) => PAD.top + plotH - (Math.max(0, v) / top) * plotH;
  const every = Math.max(1, Math.ceil(44 / slot));
  const last = rows.length - 1;
  const ticks = [0, top / 2, top];
  const a = active !== null ? rows[active] : null;
  return (
    <div className="relative" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={summary.title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeWidth={1} />
            <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-ink-3)" className="tabular-nums">
              {compact(t, summary.unit)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cx = PAD.left + slot * i + slot / 2;
          const h = Math.max(0, PAD.top + plotH - y(r.value));
          const x = cx - bar / 2;
          const yy = PAD.top + plotH - h;
          const rr = Math.min(4, h, bar / 2);
          // Square at the baseline, 4px round at the data end.
          const d = h > 0 ? `M${x},${PAD.top + plotH} V${yy + rr} Q${x},${yy} ${x + rr},${yy} H${x + bar - rr} Q${x + bar},${yy} ${x + bar},${yy + rr} V${PAD.top + plotH} Z` : "";
          return (
            <g key={r.key}>
              {d ? <path d={d} fill="var(--color-brand)" opacity={active === null || active === i ? 1 : 0.55} /> : null}
              {i % every === 0 || i === last ? (
                <text x={cx} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--color-ink-3)">
                  {r.label}
                </text>
              ) : null}
              {i === last && r.value > 0 && active === null ? (
                <text x={cx} y={yy - 5} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-ink)">
                  {compact(r.value, summary.unit)}
                </text>
              ) : null}
              <rect
                x={PAD.left + slot * i}
                y={PAD.top}
                width={slot}
                height={plotH}
                fill="transparent"
                tabIndex={0}
                aria-label={`${r.label}: ${value(r.value, summary.unit)}`}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                className="cursor-default outline-none focus-visible:fill-[var(--color-brand-soft)]"
              />
            </g>
          );
        })}
      </svg>
      {a && active !== null ? (
        <div
          className="pointer-events-none absolute -translate-x-1/2 rounded border border-line bg-white px-2 py-1 text-xs shadow-sm"
          style={{ left: `${((PAD.left + slot * active + slot / 2) / W) * 100}%`, top: 0 }}
        >
          <div className="font-semibold tabular-nums text-ink">{value(a.value, summary.unit)}</div>
          <div className="text-ink-3">
            {a.label}
            {a.count ? ` · ${a.count} counted` : ""}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The rows as a table, for months and weeks (bars carry theirs already). */
export function SummaryTable({ summary }: { summary: Summary }) {
  return (
    <table className="data">
      <thead>
        <tr>
          <th>{summary.spec.by === "month" ? "Month" : "Week of"}</th>
          <th className="num">{summary.unit === "h" ? "Hours" : "Amount"}</th>
          <th className="num">Counted</th>
        </tr>
      </thead>
      <tbody>
        {summary.rows.map((r) => (
          <tr key={r.key}>
            <td>{summary.spec.by === "month" ? new Date(`${r.key}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : new Date(`${r.key}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</td>
            <td className="num">{value(r.value, summary.unit)}</td>
            <td className="num">{r.count}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td className="font-medium">Total</td>
          <td className="num font-medium">{value(summary.total, summary.unit)}</td>
          <td className="num">{summary.count}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** How the number was made: in words, how many records, the list they come from, and the query itself. */
export function SummaryWorking({ summary, onNavigate }: { summary: Summary; onNavigate?: () => void }) {
  return (
    <div className="space-y-1 text-xs text-ink-3">
      <p>
        {summary.how} {summary.count ? `${summary.count} counted.` : "Nothing counted."}
        {summary.list ? (
          <>
            {" "}
            <Link href={summary.list} onClick={onNavigate} className="text-brand hover:underline">
              See them in the list
            </Link>
          </>
        ) : null}
      </p>
      <details>
        <summary className="cursor-pointer text-ink-2">The query</summary>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded border border-line bg-paper p-2 font-mono text-[11px] leading-snug text-ink-2">{summary.sql}</pre>
      </details>
    </div>
  );
}
