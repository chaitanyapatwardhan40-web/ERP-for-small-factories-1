import { and, asc, eq, inArray } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { items, locations } from "@/lib/db/schema";
import { PrintButton } from "@/components/print-button";
import { QrCode } from "@/components/qr";
import type { SHORT } from "@/modules/frontline/resolve";
import { itemStock } from "@/modules/frontline/work";

export const metadata = { title: "Labels" };

type Label = { key: string; kind: keyof typeof SHORT; code: string; lot?: string | null; title: string; detail: string };

/**
 * Shelf, product and lot labels with a QR code, three across (a 30-up label
 * sheet, 2⅝ by 1 inch). Scanned on the floor a shelf label opens the place,
 * a product label the product, a lot label the lot.
 */
export default async function PrintLabelsPage({ searchParams }: { searchParams: Promise<{ kind?: string; id?: string; ids?: string; copies?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const copies = Math.min(30, Math.max(1, Number(sp.copies) || 1));
  const ids = (sp.ids ?? sp.id ?? "").split(",").filter(isUuid);
  let labels: Label[] = [];
  if (sp.kind === "location") {
    const rows = await db
      .select()
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.active, true), ids.length ? inArray(locations.id, ids) : undefined))
      .orderBy(asc(locations.code));
    labels = rows.map((l) => ({ key: l.id, kind: "location", code: l.code, title: l.code, detail: l.name }));
  } else if (ids.length) {
    const rows = await db
      .select()
      .from(items)
      .where(and(eq(items.orgId, ctx.orgId), inArray(items.id, ids)))
      .orderBy(asc(items.sku));
    for (const it of rows) {
      labels.push({ key: it.id, kind: "item", code: it.sku, title: it.sku, detail: it.name });
      if (it.trackLots) {
        const lots = [...new Set((await itemStock(db, ctx.orgId, it.id)).filter((s) => s.lotNumber && s.qty > 0).map((s) => s.lotNumber as string))];
        for (const lot of lots) labels.push({ key: `${it.id}-${lot}`, kind: "item", code: it.sku, lot, title: `${it.sku} · lot ${lot}`, detail: it.name });
      }
    }
  }
  const sheet = labels.flatMap((l) => Array.from({ length: copies }, (_, i) => ({ ...l, key: `${l.key}-${i}` })));
  return (
    <div className="mx-auto max-w-[8.5in] bg-white p-6 print:p-0">
      <div className="no-print mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-ink-2">
          {labels.length} label{labels.length === 1 ? "" : "s"}
          {copies > 1 ? `, ${copies} of each` : ""}. Print at actual size on a 30-up sheet (2⅝ × 1 in).
        </p>
        <PrintButton />
      </div>
      {sheet.length ? (
        <div className="grid grid-cols-3 gap-x-[0.125in]">
          {sheet.map((l) => (
            <div key={l.key} className="flex h-[1in] items-center gap-2 overflow-hidden border border-dashed border-line px-2 print:border-transparent" style={{ breakInside: "avoid" }}>
              <QrCode kind={l.kind} code={l.code} lot={l.lot} size={80} />
              <div className="min-w-0">
                <div className="truncate font-mono text-sm font-semibold">{l.title}</div>
                <div className="line-clamp-2 text-[10px] leading-tight text-ink-2">{l.detail}</div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-ink-3">Nothing to print. Open labels from a product or from Stock locations.</p>
      )}
    </div>
  );
}
