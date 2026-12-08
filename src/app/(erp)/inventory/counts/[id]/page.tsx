import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { fmtDateTime, fmtMoney, fmtQty } from "@/lib/money";
import { Badge, Card, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { Button, LinkButton } from "@/components/ui/button";
import { cancelCountAction, enterCountsAction, postCountAction, recountAction } from "@/modules/counts/actions";
import { CountError, countDetail } from "@/modules/counts/service";

export const metadata = { title: "Count sheet" };

/** One count sheet: type in paper counts, review the differences, count again or post. */
export default async function CountSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const detail = await countDetail(db, ctx.orgId, id).catch((e) => {
    if (e instanceof CountError) return null;
    throw e;
  });
  if (!detail) notFound();
  const { session: s, lines } = detail;
  const open = s.status === "open" || s.status === "review";
  const todo = lines.filter((l) => l.status === "pending" || l.status === "recount");
  const counted = lines.filter((l) => l.countedQty !== null);
  const off = counted.filter((l) => l.right === false);
  const up = counted.reduce((n, l) => n + Math.max(0, l.varianceValue ?? 0), 0);
  const down = counted.reduce((n, l) => n + Math.min(0, l.varianceValue ?? 0), 0);
  const canPost = can(ctx.role, "inventory.post_counts");
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {s.number} <StatusBadge status={s.status} />
          </span>
        }
        description={`${s.scope}${s.blind ? " · blind" : ""}${s.notes ? ` · ${s.notes}` : ""}`}
        crumbs={[
          { href: "/inventory", label: "Inventory" },
          { href: "/inventory/counts", label: "Cycle counts" },
        ]}
        actions={
          <>
            <LinkButton href={`/print/count/${s.id}`} variant="secondary">
              Print sheet
            </LinkButton>
            {open ? (
              <form action={cancelCountAction}>
                <input type="hidden" name="sessionId" value={s.id} />
                <Button type="submit" variant="danger">
                  Cancel
                </Button>
              </form>
            ) : null}
          </>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Counted" value={`${counted.length} of ${lines.length}`} hint={todo.length ? `${todo.length} still to count` : "every line counted"} />
        <Stat
          label="Right"
          value={counted.length ? `${Math.round((detail.right / counted.length) * 100)}%` : "—"}
          tone={!counted.length ? undefined : off.length ? "warn" : "good"}
          hint={`${off.length} line${off.length === 1 ? "" : "s"} off`}
        />
        <Stat label="Found" value={fmtMoney(up)} hint="counted above the book, at cost" />
        <Stat label="Missing" value={fmtMoney(Math.abs(down))} hint="counted below the book, at cost" tone={down < 0 ? "warn" : undefined} />
      </div>

      {s.status === "posted" ? (
        <div role="status" className="mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">
          Posted{s.postedAt ? ` ${fmtDateTime(s.postedAt)}` : ""}: {fmtMoney(up)} found and {fmtMoney(Math.abs(down))} missing went to the ledger as adjustments; {counted.length - off.length} of{" "}
          {counted.length} lines were right.
        </div>
      ) : null}

      {open && todo.length ? (
        <Card title={`To count (${todo.length})`} padded={false} className="mb-4">
          <ActionForm action={enterCountsAction}>
            <input type="hidden" name="sessionId" value={s.id} />
            <table className="data">
              <thead>
                <tr>
                  <th>Place</th>
                  <th>Product</th>
                  <th>Lot</th>
                  <th>Class</th>
                  <th className="w-36">Counted</th>
                </tr>
              </thead>
              <tbody>
                {todo.map((l, i) => (
                  <tr key={l.id}>
                    <td className="font-mono text-xs">{l.location}</td>
                    <td>
                      <Link href={`/items/${l.itemId}`} className="text-brand hover:underline">
                        {l.sku}
                      </Link>{" "}
                      <span className="text-ink-3">{l.name}</span> {l.status === "recount" ? <Badge tone="warn">count again</Badge> : null}
                    </td>
                    <td>{l.lotNumber ?? ""}</td>
                    <td>{l.abcClass}</td>
                    <td>
                      <input type="hidden" name={`lines[${i}][lineId]`} value={l.id} />
                      <Input name={`lines[${i}][qty]`} type="number" step="any" min="0" className="text-right" aria-label={`Counted ${l.sku} at ${l.location}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2">
              <p className="text-xs text-ink-3">People counting under /go fill these in as they go. Type counts from a paper sheet here; blank lines stay to count.</p>
              <SubmitButton variant="secondary">Save counts</SubmitButton>
            </div>
          </ActionForm>
        </Card>
      ) : null}

      <Card title={open ? "Counted" : "Lines"} padded={false} className="mb-4">
        <ActionForm action={recountAction}>
          <input type="hidden" name="sessionId" value={s.id} />
          <table className="data">
            <thead>
              <tr>
                {open ? <th className="w-8"></th> : null}
                <th>Place</th>
                <th>Product</th>
                <th>Lot</th>
                <th className="num">Book</th>
                <th className="num">Counted</th>
                <th className="num">Difference</th>
                <th className="num">Value</th>
                <th>Counted by</th>
              </tr>
            </thead>
            <tbody>
              {counted.map((l) => (
                <tr key={l.id} className={l.right === false ? "bg-warn-soft/50" : ""}>
                  {open ? (
                    <td>
                      <input type="checkbox" name="recount" value={l.id} defaultChecked={l.right === false} aria-label={`Count ${l.sku} at ${l.location} again`} />
                    </td>
                  ) : null}
                  <td className="font-mono text-xs">{l.location}</td>
                  <td>
                    <Link href={`/items/${l.itemId}`} className="text-brand hover:underline">
                      {l.sku}
                    </Link>{" "}
                    <span className="text-ink-3">{l.name}</span> {l.added ? <Badge>found</Badge> : null}
                  </td>
                  <td>{l.lotNumber ?? ""}</td>
                  <td className="num">{fmtQty(l.bookQty ?? 0)}</td>
                  <td className="num">{fmtQty(l.countedQty ?? 0)}</td>
                  <td className={`num ${l.variance ? (l.variance > 0 ? "text-good" : "text-bad") : ""}`}>{l.variance ? `${l.variance > 0 ? "+" : ""}${fmtQty(l.variance)}` : "0"}</td>
                  <td className="num">{l.varianceValue ? fmtMoney(l.varianceValue) : ""}</td>
                  <td className="text-xs text-ink-3">
                    {l.countedBy ?? "office"}
                    {l.countedAt ? ` · ${fmtDateTime(l.countedAt)}` : ""}
                  </td>
                </tr>
              ))}
              {!counted.length ? (
                <tr>
                  <td colSpan={open ? 9 : 8} className="text-ink-3">
                    Nothing counted yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {open && counted.length ? (
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2">
              <p className="text-xs text-ink-3">Lines that are off are ticked. Send them back and the counter sees them again, blind.</p>
              <SubmitButton variant="secondary">Count the ticked lines again</SubmitButton>
            </div>
          ) : null}
        </ActionForm>
      </Card>

      {open && counted.length ? (
        <Card title="Post">
          <ActionForm action={postCountAction} className="flex flex-wrap items-center justify-between gap-3">
            <input type="hidden" name="sessionId" value={s.id} />
            <p className="text-sm text-ink-2">
              Posting turns each difference into a stock adjustment at average cost and books it to inventory adjustments.
              {todo.length ? ` The ${todo.length} line${todo.length === 1 ? "" : "s"} not counted ${todo.length === 1 ? "is" : "are"} left off.` : ""}
            </p>
            {canPost ? (
              <SubmitButton>
                Post {counted.length} line{counted.length === 1 ? "" : "s"}
              </SubmitButton>
            ) : (
              <span className="text-sm text-ink-3">The owner or the office posts counts.</span>
            )}
          </ActionForm>
        </Card>
      ) : null}
    </>
  );
}
