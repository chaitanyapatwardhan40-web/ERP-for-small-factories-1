import Link from "@/components/ui/link";
import { Card } from "@/components/ui/page";
import { fmtMoney, fmtQty } from "@/lib/money";
import type { Trend } from "@/modules/reports/trends";

/** A small line of the last weeks' values; missing weeks leave a gap. */
export function Sparkline({ points, good }: { points: { value: number | null }[]; good: "up" | "down" }) {
  const w = 160,
    h = 36,
    pad = 3;
  const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
  if (!vals.length) return <svg width={w} height={h} className="block" />;
  const min = Math.min(...vals),
    max = Math.max(...vals);
  const span = max - min || 1;
  const x = (i: number) => pad + (i / Math.max(1, points.length - 1)) * (w - 2 * pad);
  const y = (v: number) => h - pad - ((v - min) / span) * (h - 2 * pad);
  const segments: string[] = [];
  let seg: string[] = [];
  points.forEach((p, i) => {
    if (p.value === null) {
      if (seg.length) segments.push(seg.join(" "));
      seg = [];
    } else seg.push(`${x(i).toFixed(1)},${y(p.value).toFixed(1)}`);
  });
  if (seg.length) segments.push(seg.join(" "));
  const last = [...points].reverse().find((p) => p.value !== null);
  const first = points.find((p) => p.value !== null);
  const better = last && first ? (good === "up" ? last.value! >= first.value! : last.value! <= first.value!) : true;
  const color = better ? "var(--color-good, #0f7b6c)" : "var(--color-warn, #9a5b00)";
  const lastIdx = points.length - 1 - [...points].reverse().findIndex((p) => p.value !== null);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block" aria-hidden="true">
      {segments.map((d, i) => (
        <polyline key={i} points={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      ))}
      {last ? <circle cx={x(lastIdx)} cy={y(last.value!)} r="2.5" fill={color} /> : null}
    </svg>
  );
}

const show = (t: Trend) => (t.latest === null ? "—" : t.unit === "$" ? fmtMoney(t.latest) : t.unit === "d" ? `${fmtQty(t.latest)} d` : `${fmtQty(t.latest)}%`);

/** Four trends on Today, eight weeks each, with the latest week in words. */
export function TrendsCard({ trends }: { trends: Trend[] }) {
  if (!trends.length) return null;
  return (
    <Card title="Trends, eight weeks" padded={false}>
      <div className="grid gap-px bg-line sm:grid-cols-2">
        {trends.map((t) => (
          <div key={t.key} className="flex items-center justify-between gap-3 bg-white px-4 py-3">
            <div className="min-w-0">
              <Link href={t.href} className="text-xs font-medium uppercase tracking-wide text-ink-3 hover:text-ink">
                {t.label}
              </Link>
              <div className="mt-0.5 text-xl font-semibold tabular-nums">{show(t)}</div>
              <div className="truncate text-xs text-ink-3" title={t.hint}>
                {t.hint}
              </div>
            </div>
            <Sparkline points={t.points} good={t.good} />
          </div>
        ))}
      </div>
    </Card>
  );
}
