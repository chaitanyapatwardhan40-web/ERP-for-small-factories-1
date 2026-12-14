"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/fields";
import { BOM_FIELDS } from "@/modules/contract/bom-fields";
import { previewBomAction, saveBomAction, type BomPreviewState } from "@/modules/contract/actions";

function Pending({ children, name, value, variant }: { children: string; name?: string; value?: string; variant?: "primary" | "secondary" }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} name={name} value={value} variant={variant}>
      {pending ? "Working…" : children}
    </Button>
  );
}

const qty = (n: number | null) => (n === null ? "" : n.toLocaleString("en-US", { maximumFractionDigits: 4 }));
const KIND = { added: "added", removed: "gone", changed: "quantity changed", same: "the same" } as const;
const TONE = { added: "text-good", removed: "text-bad", changed: "text-warn", same: "text-ink-3" } as const;

/**
 * A customer's bill of materials read from their sheet: choose the file, see
 * each line matched to a part here and set against the revision in force,
 * say what the unmatched lines are, and save it as the new revision.
 */
export function BomImport({ itemId, sku, customers, defaultCustomerId }: { itemId: string; sku: string; customers: { id: string; name: string }[]; defaultCustomerId: string | null }) {
  const [state, preview] = useActionState(previewBomAction, {} as BomPreviewState);
  const [done, save] = useActionState(saveBomAction, {} as BomPreviewState);
  const p = state?.preview;

  if (done?.saved) {
    const s = done.saved;
    return (
      <div className="space-y-3" data-bom-saved>
        <div className="rounded border border-good/30 bg-good-soft px-4 py-3 text-sm text-good">
          Revision {s.rev} of {sku} is saved: {s.lines} {s.lines === 1 ? "line" : "lines"}
          {s.created ? `, ${s.created} new ${s.created === 1 ? "part" : "parts"}` : ""}.{s.replaced ? ` Revision ${s.replaced} stays on file, and on the jobs that were released with it.` : ""}
        </div>
        <div className="flex gap-3 text-sm">
          <Link href={`/items/${s.itemId}`} className="text-brand hover:underline">
            Back to {sku}
          </Link>
          <Link href={`/items/${s.itemId}/bom`} className="text-brand hover:underline">
            Read another sheet
          </Link>
        </div>
      </div>
    );
  }

  const unmatched = p ? p.rows.filter((r) => !r.match) : [];
  const matched = p ? p.rows.filter((r) => r.match) : [];
  const changes = p ? p.diff.filter((d) => d.kind !== "same") : [];
  const same = p ? p.diff.filter((d) => d.kind === "same").length : 0;
  const hidden = p ? (
    <>
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="payload" value={p.payload} />
      <input type="hidden" name="filename" value={p.filename} />
      <input type="hidden" name="sample" value={p.sample ? "1" : ""} />
      {p.original ? (
        <>
          <input type="hidden" name="originalName" value={p.original.name} />
          <input type="hidden" name="originalMime" value={p.original.mime} />
          <input type="hidden" name="originalB64" value={p.original.b64} />
        </>
      ) : null}
    </>
  ) : null;

  return (
    <div className="space-y-4">
      {p ? null : (
        <form action={preview} className="flex flex-wrap items-end gap-3 rounded border border-dashed border-line bg-white p-4">
          <input type="hidden" name="itemId" value={itemId} />
          <div>
            <span className="mb-1 block text-xs font-medium text-ink-2">The customer&apos;s sheet (.xlsx, .xls, .csv)</span>
            <input name="file" type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm" className="text-sm" />
          </div>
          <div className="w-56">
            <span className="mb-1 block text-xs font-medium text-ink-2">Whose it is</span>
            <Select name="customerId" defaultValue={defaultCustomerId ?? ""}>
              <option value="">No customer (our own design)</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <Pending>Check the sheet</Pending>
          <Pending name="sample" value="1" variant="secondary">
            Use a sample sheet
          </Pending>
          <span className="basis-full text-xs text-ink-3">Nothing is saved until you have seen what changes. With no sheet to hand, the sample is the revision in force in the customer&apos;s part numbers, with three changes to find.</span>
        </form>
      )}
      {state?.error ? <div className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">{state.error}</div> : null}
      {done?.error ? (
        <div className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">
          {done.error}
        </div>
      ) : null}
      {p ? (
        <form action={save} className="space-y-4" data-bom-preview>
          {hidden}
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56">
              <span className="mb-1 block text-xs font-medium text-ink-2">Whose it is</span>
              <Select name="customerId" defaultValue={p.customerId ?? ""}>
                <option value="">No customer (our own design)</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-28">
              <span className="mb-1 block text-xs font-medium text-ink-2">Save as revision</span>
              <Input name="rev" defaultValue={p.rev} required />
            </div>
            {p.sheets.length > 1 ? (
              <div>
                <span className="mb-1 block text-xs font-medium text-ink-2">Sheet</span>
                <Select name="sheetIndex" defaultValue={String(p.sheetIndex)}>
                  {p.sheets.map((s, i) => (
                    <option key={s.name} value={i}>
                      {s.name} ({s.rowCount} rows)
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <input type="hidden" name="sheetIndex" value={p.sheetIndex} />
            )}
            <Button type="submit" formAction={preview} variant="secondary">
              Check again
            </Button>
            <span className="text-sm text-ink-3" data-bom-file>
              {p.filename} · {p.rows.length} {p.rows.length === 1 ? "part" : "parts"}
              {p.currentRev ? ` · revision ${p.currentRev} is in force` : " · no revision yet"}
            </span>
          </div>
          {p.problems.length ? (
            <ul className="list-inside list-disc rounded border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn" data-bom-problems>
              {p.problems.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          ) : null}
          <details className="rounded border border-line bg-white" open={!p.columns.partNumber || !p.columns.qty}>
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Columns (found from the headers; open to change, then Check again)</summary>
            <div className="flex flex-wrap gap-3 border-t border-line p-3">
              {BOM_FIELDS.map((f) => (
                <div key={f.key} className="w-48">
                  <span className="mb-1 block text-xs text-ink-2">
                    {f.label}
                    {f.required ? <span className="text-bad"> *</span> : null}
                  </span>
                  <select name={`col[${f.key}]`} defaultValue={p.columns[f.key] ?? ""} className="w-full rounded border border-line bg-white px-2 py-1 text-sm">
                    <option value="">not in the sheet</option>
                    {p.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </details>

          <div className="overflow-x-auto rounded border border-line bg-white">
            <div className="border-b border-line px-3 py-2 text-sm font-medium">
              What changes{p.currentRev ? ` from revision ${p.currentRev}` : ""}
              <span className="ml-2 font-normal text-ink-3">
                {changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"}` : "nothing"}
                {same ? `, ${same} ${same === 1 ? "line" : "lines"} the same` : ""}
              </span>
            </div>
            <table className="data" data-bom-diff>
              <thead>
                <tr>
                  <th>Part</th>
                  <th>Change</th>
                  <th className="num">Was</th>
                  <th className="num">Now</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((d) => (
                  <tr key={`${d.kind}-${d.sku}`} data-kind={d.kind}>
                    <td>
                      <span className="font-medium">{d.sku}</span> <span className="text-ink-3">{d.name}</span>
                    </td>
                    <td className={TONE[d.kind]}>{KIND[d.kind]}</td>
                    <td className="num">{qty(d.was)}</td>
                    <td className="num">{qty(d.now)}</td>
                  </tr>
                ))}
                {!changes.length ? (
                  <tr>
                    <td colSpan={4} className="text-ink-3">
                      The sheet says what the revision in force says.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {unmatched.length ? (
            <div className="overflow-x-auto rounded border border-line bg-white">
              <div className="border-b border-line px-3 py-2 text-sm font-medium">
                Not a part here yet <span className="ml-2 font-normal text-ink-3">say what each one is</span>
              </div>
              <table className="data" data-bom-new>
                <thead>
                  <tr>
                    <th>Their part number</th>
                    <th>Description</th>
                    <th className="num">Qty</th>
                    <th>It is</th>
                    <th>Or it is our part</th>
                  </tr>
                </thead>
                <tbody>
                  {unmatched.map((r) => (
                    <tr key={r.row}>
                      <td className="font-medium">{r.partNumber}</td>
                      <td>{r.description}</td>
                      <td className="num">{qty(r.qty)}</td>
                      <td>
                        <select name={`do[${r.row}]`} defaultValue={r.supplied && p.customerId ? "supplied" : "buy"} className="w-full rounded border border-line bg-white px-2 py-1 text-sm" aria-label={`What ${r.partNumber} is`}>
                          {p.customerId ? <option value="supplied">a new part {p.customer} supplies</option> : null}
                          <option value="buy">a new part we buy</option>
                          <option value="skip">left out of the bill</option>
                        </select>
                      </td>
                      <td>
                        <Input name={`as[${r.row}]`} placeholder="part number here" aria-label={`Our part number for ${r.partNumber}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <details className="rounded border border-line bg-white">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
              Matched to parts here <span className="ml-2 font-normal text-ink-3">{matched.length} of {p.rows.length}</span>
            </summary>
            <table className="data" data-bom-matched>
              <thead>
                <tr>
                  <th>Their part number</th>
                  <th>Part here</th>
                  <th>Found by</th>
                  <th className="num">Qty</th>
                  <th>Reference</th>
                </tr>
              </thead>
              <tbody>
                {matched.map((r) => (
                  <tr key={r.row}>
                    <td>{r.partNumber}</td>
                    <td>
                      <span className="font-medium">{r.match?.sku}</span> <span className="text-ink-3">{r.match?.name}</span>
                      {r.match?.supplied ? <span className="ml-1 text-xs text-ink-3">(the customer supplies it)</span> : null}
                    </td>
                    <td className="text-ink-2">{r.match?.how}</td>
                    <td className="num">{qty(r.qty)}</td>
                    <td className="text-xs text-ink-3">{r.refDes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>

          <div className="flex flex-wrap items-center gap-3">
            <Pending>Save the revision</Pending>
            <Link href={`/items/${itemId}/bom`} className="text-sm text-ink-2 hover:underline">
              Start over
            </Link>
            <span className="text-sm text-ink-3">Jobs already open keep the revision they were released with.</span>
          </div>
        </form>
      ) : null}
    </div>
  );
}
