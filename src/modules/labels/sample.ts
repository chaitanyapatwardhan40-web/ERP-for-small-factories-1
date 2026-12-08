import { randomInt } from "node:crypto";

/**
 * Made-up labels for the sample companies, so the demo shows the whole flow
 * without an EasyPost account. Prices follow weight and distance roughly like
 * the real ones; the label says SAMPLE across it and the tracking number goes
 * nowhere.
 */
export type SampleRate = { id: string; carrier: string; service: string; amount: number; days: number };

const SERVICES = [
  { carrier: "USPS", service: "Ground Advantage", base: 4.75, perLb: 0.95, perZone: 0.45, days: (z: number) => 2 + Math.ceil(z / 2) },
  { carrier: "USPS", service: "Priority Mail", base: 8.4, perLb: 1.25, perZone: 0.7, days: (z: number) => 1 + Math.ceil(z / 3) },
  { carrier: "UPS", service: "Ground", base: 10.2, perLb: 1.05, perZone: 0.8, days: (z: number) => Math.max(1, Math.ceil(z * 0.6)) },
  { carrier: "FedEx", service: "Ground", base: 10.9, perLb: 1.0, perZone: 0.85, days: (z: number) => Math.max(1, Math.ceil(z * 0.6)) },
  { carrier: "UPS", service: "2nd Day Air", base: 21.5, perLb: 2.2, perZone: 1.6, days: () => 2 },
];

/** USPS-style zones from the first digit of each ZIP code: 1 next door, 8 across the country. */
export function sampleZone(fromZip: string | undefined, toZip: string | undefined) {
  const a = Number((fromZip ?? "").trim()[0]);
  const b = Number((toZip ?? "").trim()[0]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !(fromZip ?? "").trim() || !(toZip ?? "").trim()) return 5;
  return Math.min(8, 1 + Math.abs(a - b));
}

export function sampleRates(weightOz: number, fromZip?: string, toZip?: string): SampleRate[] {
  const lb = Math.max(weightOz / 16, 0.25);
  const zone = sampleZone(fromZip, toZip);
  return SERVICES.map((s) => ({
    id: `sample_${s.carrier}_${s.service}`.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    carrier: s.carrier,
    service: s.service,
    amount: Math.round((s.base + s.perLb * lb + s.perZone * zone) * 100) / 100,
    days: s.days(zone),
  })).sort((x, y) => x.amount - y.amount);
}

export function sampleTrackingCode(carrier: string) {
  const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join("");
  if (carrier === "UPS") return `1Z${Array.from({ length: 16 }, () => "0123456789ABCDEFGHJKLMNPRSTUVWXYZ"[randomInt(33)]).join("")}`;
  if (carrier === "FedEx") return digits(12);
  return `9400${digits(18)}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A 4 by 6 inch label drawn as SVG, with SAMPLE across it. */
export function sampleLabelSvg(input: { from: string[]; to: string[]; carrier: string; service: string; tracking: string; reference: string; weightOz: number }) {
  const lines = (xs: string[], x: number, y: number, size: number) => xs.map((l, i) => `<text x="${x}" y="${y + i * (size + 4)}" font-size="${size}">${esc(l)}</text>`).join("");
  let seed = 0;
  for (const ch of input.tracking) seed = (seed * 31 + ch.charCodeAt(0)) % 9973;
  const bars: string[] = [];
  let x = 24;
  while (x < 360) {
    seed = (seed * 7919 + 17) % 9973;
    const w = 1 + (seed % 4);
    bars.push(`<rect x="${x}" y="430" width="${w}" height="70" fill="#000"/>`);
    x += w + 1 + ((seed >> 3) % 3);
  }
  const lb = (input.weightOz / 16).toFixed(1);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="6in" viewBox="0 0 384 576" font-family="Helvetica, Arial, sans-serif">
<rect x="0" y="0" width="384" height="576" fill="#fff"/>
<rect x="6" y="6" width="372" height="564" fill="none" stroke="#000" stroke-width="2"/>
<text x="20" y="44" font-size="30" font-weight="bold">${esc(input.carrier)}</text>
<text x="364" y="44" font-size="14" text-anchor="end">${esc(input.service)}</text>
<line x1="6" y1="60" x2="378" y2="60" stroke="#000" stroke-width="2"/>
<text x="20" y="80" font-size="10" font-weight="bold">FROM</text>
${lines(input.from, 20, 96, 11)}
<line x1="6" y1="170" x2="378" y2="170" stroke="#000" stroke-width="1"/>
<text x="20" y="192" font-size="11" font-weight="bold">SHIP TO</text>
${lines(input.to, 32, 216, 16)}
<line x1="6" y1="330" x2="378" y2="330" stroke="#000" stroke-width="1"/>
<text x="20" y="352" font-size="11">Weight ${lb} lb</text>
<text x="364" y="352" font-size="11" text-anchor="end">Ref ${esc(input.reference)}</text>
<text x="192" y="410" font-size="13" text-anchor="middle" font-weight="bold">TRACKING # ${esc(input.tracking)}</text>
${bars.join("")}
<text x="192" y="528" font-size="12" text-anchor="middle">${esc(input.tracking)}</text>
<g transform="translate(192 300) rotate(-35)"><rect x="-210" y="-34" width="420" height="68" fill="#fff" fill-opacity="0.85" stroke="#b42318" stroke-width="3"/><text x="0" y="-4" font-size="30" font-weight="bold" fill="#b42318" text-anchor="middle">SAMPLE LABEL</text><text x="0" y="24" font-size="15" font-weight="bold" fill="#b42318" text-anchor="middle">NOT VALID FOR SHIPPING</text></g>
</svg>`;
}
