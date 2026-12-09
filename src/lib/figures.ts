/** Numbers as a chart or a summary shows them: whole dollars, hours to the tenth. Shared by server and browser. */
const whole = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

export function figure(n: number, unit: "$" | "h") {
  if (unit === "h") return `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} h`;
  return `${n < 0 ? "-" : ""}$${whole(Math.abs(n))}`;
}

/** Short, for an axis: $12K, $1.2M, 340 h. */
export function figureShort(n: number, unit: "$" | "h") {
  const a = Math.abs(n);
  const s = a >= 1_000_000 ? `${+(a / 1_000_000).toFixed(1)}M` : a >= 10_000 ? `${Math.round(a / 1000)}K` : a >= 1000 ? `${+(a / 1000).toFixed(1)}K` : whole(a);
  return unit === "h" ? `${s} h` : `${n < 0 ? "-" : ""}$${s}`;
}
