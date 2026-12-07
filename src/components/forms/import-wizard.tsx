"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/fields";
import { ENTITIES, JOIN, seeRecordsHref, type EntityKind } from "@/modules/importer/mapping";
import { confirmImportAction, previewImportAction, type PreviewState } from "@/modules/importer/actions";

function Pending({ children }: { children: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? "Working…" : children}
    </Button>
  );
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

type TbLine = NonNullable<NonNullable<PreviewState["preview"]>["check"]["tb"]>["lines"][number];

function TrialBalanceTable({ lines, chart }: { lines: TbLine[]; chart: { id: string; label: string }[] }) {
  return (
    <div className="overflow-x-auto rounded border border-line bg-white">
      <table className="data">
        <thead>
          <tr>
            <th>Line in your trial balance</th>
            <th className="num">Debit</th>
            <th className="num">Credit</th>
            <th>Posts to</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.row} className={l.target.kind === "skip" ? "text-ink-3" : ""}>
              <td>
                {l.code ? <span className="text-ink-3">{l.code} </span> : null}
                {l.account}
              </td>
              <td className="num">{l.debit ? money(l.debit) : ""}</td>
              <td className="num">{l.credit ? money(l.credit) : ""}</td>
              <td>
                <select name={`tb[${l.row}]`} defaultValue={l.target.kind === "existing" ? l.target.id : l.target.kind} className="w-full rounded border border-line bg-white px-2 py-1 text-sm">
                  <option value="new">{l.auto.kind === "new" ? l.auto.label : `new account: ${l.account}`}</option>
                  {chart.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                  <option value="skip">skip{l.auto.kind === "skip" ? `: ${l.auto.why}` : ""}</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Step 1 upload → step 2 check and confirm → step 3 result. One screen, three states. */
export function ImportWizard({ aiEnabled, today }: { aiEnabled: boolean; today: string }) {
  const [state, preview] = useActionState(previewImportAction, {} as PreviewState);
  const [done, confirm] = useActionState(confirmImportAction, {} as PreviewState);
  const p = state?.preview;
  const kinds = Object.keys(ENTITIES) as EntityKind[];

  if (done?.result) {
    const r = done.result;
    return (
      <div className="space-y-3">
        <div className="rounded border border-good/30 bg-good-soft px-4 py-3 text-sm text-good">
          <strong>{ENTITIES[r.kind].label}:</strong> {r.created} {r.kind === "trial_balance" ? "lines posted" : "created"}, {r.updated} updated, {r.skipped} skipped{r.errors.length ? `, ${r.errors.length} with problems` : ""}.
        </div>
        {r.notes.length ? (
          <ul className="list-inside list-disc text-sm text-ink-2">
            {r.notes.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        ) : null}
        {r.errors.length ? (
          <ul className="list-inside list-disc text-sm text-bad">
            {r.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        ) : null}
        <div className="flex gap-2 text-sm">
          <Link href="/import" className="text-brand hover:underline">
            Import another file
          </Link>
          <Link href={seeRecordsHref(r.kind)} className="text-brand hover:underline">
            See the records
          </Link>
        </div>
      </div>
    );
  }

  const c = p?.check;
  const options = p ? [...p.headers, ...Object.values(p.mapping).filter((v): v is string => !!v && v.includes(JOIN))] : [];
  const money$ = p?.kind === "open_invoices" || p?.kind === "open_bills" || p?.kind === "trial_balance";

  return (
    <div className="space-y-4">
      <form action={preview} className="flex flex-wrap items-end gap-3 rounded border border-dashed border-line bg-white p-4">
        <div>
          <span className="mb-1 block text-xs font-medium text-ink-2">Spreadsheet (.xlsx, .xls, .csv)</span>
          <input name="file" type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm" className="text-sm" required={!p} />
        </div>
        <Pending>Read file</Pending>
        <span className="text-xs text-ink-3">QuickBooks, Xero and Sage 100 exports are recognised. {aiEnabled ? "Other files are mapped from their headers and sample rows." : "Other files are mapped from their header names."}</span>
      </form>
      {state?.error ? <div className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">{state.error}</div> : null}
      {done?.error ? <div className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">{done.error}</div> : null}
      {p && c ? (
        <form action={confirm} className="space-y-4">
          <input type="hidden" name="payload" value={p.payload} />
          <input type="hidden" name="filename" value={p.filename} />
          <input type="hidden" name="prevKind" value={p.kind} />
          <input type="hidden" name="system" value={p.source?.system ?? ""} />
          {p.sheets.length > 1 ? null : <input type="hidden" name="sheetIndex" value={p.sheetIndex} />}
          {money$ ? null : <input type="hidden" name="asOf" value={p.asOf} />}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <span className="mb-1 block text-xs font-medium text-ink-2">This looks like</span>
              <Select name="kind" defaultValue={p.kind}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {ENTITIES[k].label}
                  </option>
                ))}
              </Select>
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
            ) : null}
            {money$ ? (
              <div>
                <span className="mb-1 block text-xs font-medium text-ink-2">Balances as of</span>
                <Input name="asOf" type="date" defaultValue={p.asOf || today} />
              </div>
            ) : null}
            <Button type="submit" formAction={preview} name="remap" value="1" variant="secondary">
              Check again
            </Button>
            <span className="text-sm text-ink-3">
              {p.filename} · {p.rowCount} rows
              {p.source ? ` · a ${p.source.system} ${p.source.label}` : p.aiModel ? ` · mapped with ${p.aiModel}` : " · mapped by header matching"}
            </span>
          </div>
          <p className="text-xs text-ink-3">{ENTITIES[p.kind].hint}</p>
          {p.notes.length ? (
            <ul className="list-inside list-disc rounded border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
              {p.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          ) : null}
          <details className="rounded border border-line bg-white" open={!p.source}>
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Columns{p.source ? " (set from the export; open to change)" : ""}</summary>
            <table className="data">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Column in your file</th>
                  <th>Sample values</th>
                </tr>
              </thead>
              <tbody>
                {ENTITIES[p.kind].fields.map((f) => {
                  const h = p.mapping[f.key];
                  return (
                    <tr key={f.key}>
                      <td className={f.required ? "font-medium" : ""}>
                        {f.label}
                        {f.required ? <span className="text-bad"> *</span> : null}
                      </td>
                      <td>
                        <select name={`map[${f.key}]`} defaultValue={h ?? ""} className="w-full rounded border border-line bg-white px-2 py-1 text-sm">
                          <option value="">— not in file —</option>
                          {options.map((hh) => (
                            <option key={hh} value={hh}>
                              {hh}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="text-xs text-ink-3">
                        {h
                          ? p.sample
                              .map((r) => (h.includes(JOIN) ? h.split(JOIN).map((x) => r[x]).filter(Boolean).join(" / ") : r[h]))
                              .filter(Boolean)
                              .slice(0, 3)
                              .join(" · ")
                          : ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="px-3 py-2 text-xs text-ink-3">Changed a column? Press Check again to see the effect before importing.</p>
          </details>

          <div className="rounded border border-line bg-white px-4 py-3 text-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {p.kind === "trial_balance" ? (
                <>
                  <span>
                    <strong>{c.counts.update}</strong> lines to accounts you have
                  </span>
                  <span>
                    <strong>{c.counts.create}</strong> new accounts
                  </span>
                  <span>
                    <strong>{c.counts.skip}</strong> skipped
                  </span>
                  {c.tb ? (
                    <span className={c.tb.difference ? "text-warn" : "text-ink-2"}>
                      debits {money(c.tb.debits)} · credits {money(c.tb.credits)}
                      {c.tb.difference ? ` · ${money(Math.abs(c.tb.difference))} to Opening Balance Equity` : " · balanced"}
                    </span>
                  ) : null}
                </>
              ) : c.docs ? (
                <>
                  <span>
                    <strong>{c.counts.create}</strong> {p.kind === "open_invoices" ? "invoices" : "bills"} to bring in, {money(c.docs.total)} open
                  </span>
                  {c.docs.newParties ? (
                    <span className="text-warn">
                      <strong>{c.docs.newParties}</strong> {p.kind === "open_invoices" ? "customers" : "vendors"} not on file will be created by name
                    </span>
                  ) : null}
                  <span>
                    <strong>{c.counts.skip}</strong> skipped
                  </span>
                </>
              ) : (
                <>
                  <span>
                    <strong>{c.counts.create}</strong> new
                  </span>
                  <span>
                    <strong>{c.counts.update}</strong> update a record on file
                  </span>
                  <span>
                    <strong>{c.counts.skip}</strong> skipped
                  </span>
                  <span className={c.counts.bad ? "text-bad" : ""}>
                    <strong>{c.counts.bad}</strong> cannot load
                  </span>
                </>
              )}
            </div>
            {c.similar.length ? (
              <div className="mt-3">
                <div className="font-medium text-warn">Might already be on file under another spelling</div>
                <ul className="mt-1 list-inside list-disc text-xs text-ink-2">
                  {c.similar.slice(0, 12).map((s) => (
                    <li key={s.row}>
                      Row {s.row}: <strong>{s.value}</strong> looks like {s.match}. Give it that code to update it, or import and merge later.
                    </li>
                  ))}
                  {c.similar.length > 12 ? <li>and {c.similar.length - 12} more</li> : null}
                </ul>
              </div>
            ) : null}
            {c.problems.length ? (
              <div className="mt-3">
                <div className="font-medium text-bad">Rows that need attention</div>
                <ul className="mt-1 list-inside list-disc text-xs text-ink-2">
                  {c.problems.slice(0, 15).map((s) => (
                    <li key={`${s.row}-${s.text}`}>
                      Row {s.row}: {s.text}
                    </li>
                  ))}
                  {c.problems.length > 15 ? <li>and {c.problems.length - 15} more</li> : null}
                </ul>
              </div>
            ) : null}
          </div>

          {c.tb && p.chart ? (
            <TrialBalanceTable lines={c.tb.lines} chart={p.chart} />
          ) : null}

          <div className="flex items-center gap-3">
            <Pending>{p.kind === "trial_balance" ? "Post the opening balances" : `Import ${p.rowCount} rows`}</Pending>
            <span className="text-xs text-ink-3">{p.kind === "trial_balance" ? "One journal entry, dated the day above." : money$ ? "Documents already on file by number are left alone." : "Rows with an existing code or SKU update that record. Nothing is written until you press the button."}</span>
          </div>
        </form>
      ) : null}
    </div>
  );
}
