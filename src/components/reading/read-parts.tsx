import Link from "@/components/ui/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { addPartyFromReadAction, discardReadAction } from "@/modules/reading/actions";
import type { DocumentRead, waitingList } from "@/modules/reading/service";
import { fmtDateTime, fmtMoney } from "@/lib/money";

/** How the document was read, in a few words. */
export function readerWords(read: Pick<DocumentRead, "reader" | "model" | "source" | "createdAt">): string {
  const how = read.reader === "model" ? `Read by the AI reader (${read.model})` : read.reader === "text" ? "Read from the PDF's text" : "Not read";
  return `${how}${read.source === "portal" ? " when the customer sent it through the portal" : ""}, ${fmtDateTime(read.createdAt)}`;
}

/** What to look at before confirming: the reader's notes, and a way to add a sender who is not on file. */
export function ReadNotes({
  read,
  notes,
  again,
  addParty,
}: {
  read: Pick<DocumentRead, "id" | "error" | "createdAt">;
  notes: string[];
  again: boolean;
  /** The sender's name when no vendor or customer matched and the user may add one. */
  addParty: { name: string; kind: "vendor" | "customer" } | null;
}) {
  if (!notes.length && !read.error && !again && !addParty) return null;
  return (
    <div className="mb-4 space-y-2">
      {again ? <Box tone="info">This file was read before, {fmtDateTime(read.createdAt)}: here is that reading.</Box> : null}
      {read.error ? <Box tone="warn">{read.error}</Box> : null}
      {notes.length || addParty ? (
        <Box tone="warn">
          <div className="font-medium">Worth a look before you confirm</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          {addParty ? (
            <ActionForm action={addPartyFromReadAction} className="mt-2 flex flex-wrap items-center gap-2">
              <input type="hidden" name="readId" value={read.id} />
              <SubmitButton size="sm" variant="secondary">
                Add {addParty.name} as a {addParty.kind}
              </SubmitButton>
              <span className="text-xs text-ink-2">with the name, email and address on the document; edit them later under {addParty.kind === "vendor" ? "Vendors" : "Customers"}.</span>
            </ActionForm>
          ) : null}
        </Box>
      ) : null}
    </div>
  );
}

function Box({ tone, children }: { tone: "warn" | "info"; children: ReactNode }) {
  return <div className={`rounded border px-3 py-2 text-sm ${tone === "warn" ? "border-warn/30 bg-warn-soft text-warn" : "border-line bg-paper text-ink-2"}`}>{children}</div>;
}

export function SetAside({ readId, books = false }: { readId: string; books?: boolean }) {
  return (
    <form action={discardReadAction} data-keep={books ? "accountant" : undefined}>
      <input type="hidden" name="readId" value={readId} />
      <Button type="submit" variant="secondary">
        Set aside
      </Button>
    </form>
  );
}

/** A reading already used or set aside: what became of it. */
export function ReadDone({ read, href, label }: { read: Pick<DocumentRead, "status" | "updatedAt" | "confirmedAt">; href: string | null; label: string | null }) {
  return (
    <div className="mb-4 rounded border border-line bg-paper px-3 py-2 text-sm text-ink-2">
      {read.status === "confirmed" && href ? (
        <>
          Recorded {fmtDateTime(read.confirmedAt)} as{" "}
          <Link href={href} className="font-medium text-brand hover:underline">
            {label}
          </Link>
          .
        </>
      ) : (
        <>Set aside {fmtDateTime(read.updatedAt)}. To use it after all, drop the file again.</>
      )}
    </div>
  );
}

/** Documents read and not yet recorded or set aside. */
export function WaitingReads({ kind, rows }: { kind: "bill" | "order"; rows: Awaited<ReturnType<typeof waitingList>> }) {
  if (!rows.length) return null;
  const base = kind === "bill" ? "/bills" : "/orders";
  return (
    <div className="mt-4">
      <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-3">Read and waiting for a look</h3>
      <ul className="divide-y divide-line rounded border border-line text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2">
            <span className="min-w-0">
              <Link href={`${base}/read/${r.id}`} className="font-medium text-brand hover:underline">
                {r.party ?? r.filename}
              </Link>
              <span className="text-ink-3">
                {" "}
                · {r.number ? `their ${kind === "bill" ? "invoice" : "PO"} ${r.number}` : r.filename} · {r.lines === 1 ? "1 line" : `${r.lines} lines`}
                {r.total !== null ? ` · ${fmtMoney(r.total)}` : ""}
                {r.source === "portal" ? " · sent through the portal" : ""}
              </span>
            </span>
            <span className="text-xs text-ink-3">read {fmtDateTime(r.createdAt)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
