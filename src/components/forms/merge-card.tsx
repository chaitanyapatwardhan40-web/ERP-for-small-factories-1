import { and, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, items, vendors } from "@/lib/db/schema";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Select } from "@/components/ui/fields";
import { mergeRecordsAction } from "@/modules/parties/actions";
import { findSimilarItems, findSimilarParties, referenceCounts, type RecordKind } from "@/modules/parties/dedupe";

/**
 * A folded-away merge: pick the record this one is a duplicate of, tick the
 * box, and everything on this one moves over. Records that look alike are
 * listed first.
 */
export async function MergeCard({ db, orgId, kind, record }: { db: DbOrTx; orgId: string; kind: RecordKind; record: { id: string; code: string; name: string; email?: string | null; phone?: string | null } }) {
  const table = kind === "customer" ? customers : kind === "vendor" ? vendors : items;
  const [others, alike, refs] = await Promise.all([
    kind === "item"
      ? db.select({ id: items.id, code: items.sku, name: items.name }).from(items).where(and(eq(items.orgId, orgId), ne(items.id, record.id))).orderBy(items.sku)
      : db
          .select({ id: table.id, code: (table as typeof customers).code, name: table.name })
          .from(table)
          .where(and(eq(table.orgId, orgId), ne(table.id, record.id)))
          .orderBy(table.name),
    kind === "item" ? findSimilarItems(db, orgId, { sku: record.code, name: record.name }, record.id) : findSimilarParties(db, orgId, kind, { name: record.name, email: record.email, phone: record.phone }, record.id),
    referenceCounts(db, orgId, kind, record.id),
  ]);
  if (!others.length) return null;
  const alikeIds = new Set(alike.map((m) => m.id));
  const rest = others.filter((o) => !alikeIds.has(o.id));
  const label = kind === "item" ? "item" : kind;
  const what = refs.length ? refs.map((r) => `${r.count} ${r.table}`).join(", ") : "nothing yet";
  return (
    <details className="rounded-md border border-line bg-white shadow-xs">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-sm text-ink-2 hover:text-ink">
        Merge into another {label}…{alike.length ? <span className="ml-2 text-warn">{alike.length} look alike</span> : null}
      </summary>
      <div className="border-t border-line p-4">
        <p className="mb-3 text-sm text-ink-2">
          Everything on <strong>{record.name}</strong> ({what}) moves to the {label} you pick, then this one is removed. Numbers and history are kept.
        </p>
        <ActionForm action={mergeRecordsAction} className="space-y-2">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="dropId" value={record.id} />
          <Select name="keepId" defaultValue={alike[0]?.id ?? ""} required>
            <option value="">Keep which {label}?</option>
            {alike.length ? (
              <optgroup label="Look alike">
                {alike.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} {m.name} ({m.reason})
                  </option>
                ))}
              </optgroup>
            ) : null}
            <optgroup label={alike.length ? "Everything else" : `All ${label}s`}>
              {rest.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.code} {o.name}
                </option>
              ))}
            </optgroup>
          </Select>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="confirm" className="accent-brand" /> I understand {record.code} will be removed and its documents moved.
          </label>
          <SubmitButton variant="danger" className="w-full">
            Merge and remove {record.code}
          </SubmitButton>
        </ActionForm>
      </div>
    </details>
  );
}
