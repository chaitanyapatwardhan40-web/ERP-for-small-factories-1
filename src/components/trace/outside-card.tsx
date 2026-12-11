import Link from "@/components/ui/link";
import { Badge, Card } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { sendOutAction } from "@/modules/purchasing/actions";
import { CertLinks, CertUpload } from "@/components/trace/cert-upload";
import type { OutsideTrace } from "@/modules/trace/service";
import { addDays, fmtDay, fmtMoney, fmtQty, today } from "@/lib/money";

export type OutsideStep = { id: string; seq: number; name: string; vendorId: string; vendor: string; leadDays: number; costEach: number; status: string; qtyComplete: number };

/**
 * A job's vendor steps as a round trip: send the parts out on a PO, print the
 * packing slip, receive them back with the vendor's cert. The cost goes on the
 * job when they are back.
 */
export function OutsideCard({ woId, woNumber, steps, sent, defaultQty, onFloor, mayBuy, mayAttach }: { woId: string; woNumber: string; steps: OutsideStep[]; sent: OutsideTrace[]; defaultQty: number; onFloor: boolean; mayBuy: boolean; mayAttach: boolean }) {
  if (!steps.length && !sent.length) return null;
  const back = `/work-orders/${woId}`;
  // POs raised by hand for this job with no step of their own still show, under the steps.
  const loose = sent.filter((o) => !o.opId || !steps.some((st) => st.id === o.opId));
  const row = (o: OutsideTrace) => (
    <div key={`${o.poId}-${o.description}`} className="text-sm" data-outside-po={o.poNumber}>
      <span className="text-ink-2">
        {o.state === "not sent" ? (
          <>
            <Link href={`/purchasing/${o.poId}`} className="text-brand hover:underline">
              {o.poNumber}
            </Link>{" "}
            is a draft: mark it sent when the parts leave.
          </>
        ) : (
          <>
            {fmtQty(o.qty)} out on{" "}
            <Link href={`/purchasing/${o.poId}`} className="text-brand hover:underline">
              {o.poNumber}
            </Link>
            {o.sentOn ? ` since ${fmtDay(o.sentOn)}` : ""}
            {o.state === "back" ? `. All back ${o.backOn ? fmtDay(o.backOn.toISOString().slice(0, 10)) : ""}` : o.state === "partly back" ? `. ${fmtQty(o.back)} back, ${fmtQty(o.qty - o.back)} still out` : o.dueBack ? `, due back ${fmtDay(o.dueBack)}` : ""}
            {o.back > 0 ? ` · ${fmtMoney((o.cost / o.qty) * o.back)} on the job` : ""}
          </>
        )}
      </span>
      <span className="ml-2 whitespace-nowrap">
        {o.state !== "not sent" ? (
          <Link href={`/print/outside/${o.poId}`} className="mr-2 text-brand hover:underline">
            Packing slip
          </Link>
        ) : null}
        {o.state === "out" || o.state === "partly back" ? (
          <Link href={`/purchasing/${o.poId}`} className="text-brand hover:underline" data-receive-back>
            Receive back
          </Link>
        ) : null}
      </span>
      {o.back > 0 ? (
        <div className="mt-1 text-sm">
          <span className="text-ink-3">Vendor&apos;s cert: </span>
          <CertLinks files={o.certs} empty={<span className="text-warn">not on file</span>} />
          {!o.certs.length && mayAttach && o.receipts[0] ? (
            <div className="mt-1 max-w-md">
              <CertUpload entityType="receipt" entityId={o.receipts[0].id} returnTo={back} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  return (
    <Card title="Outside processing">
      <div className="space-y-4" data-outside>
        {steps.map((st) => {
          const mine = sent.filter((o) => o.opId === st.id);
          return (
            <div key={st.id} data-outside-step={st.seq}>
              <div className="mb-1 flex items-center gap-2">
                <span className="font-medium">
                  {st.seq} · {st.name}
                </span>
                <span className="text-ink-3">{st.vendor}</span>
                {mine.length ? <Badge tone={mine.every((o) => o.state === "back") ? "good" : mine.some((o) => o.state === "not sent") ? "neutral" : "info"}>{mine.every((o) => o.state === "back") ? "back" : mine.some((o) => o.state === "partly back") ? "partly back" : mine.some((o) => o.state === "out") ? "out" : "not sent"}</Badge> : st.status === "complete" ? <Badge tone="good">done</Badge> : <Badge>not sent</Badge>}
              </div>
              {mine.map(row)}
              {!mine.length && st.status !== "complete" ? (
                onFloor && mayBuy ? (
                  <ActionForm action={sendOutAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="operationId" value={st.id} />
                    <input type="hidden" name="returnTo" value={back} />
                    <div className="w-24">
                      <span className="mb-1 block text-xs text-ink-2">Parts</span>
                      <Input name="qty" type="number" step="0.0001" min="0" defaultValue={defaultQty} required aria-label={`Parts to send for ${st.name}`} />
                    </div>
                    <div className="w-40">
                      <span className="mb-1 block text-xs text-ink-2">Due back</span>
                      <Input name="expectedDate" type="date" defaultValue={addDays(today(), st.leadDays || 5)} aria-label={`Due back from ${st.vendor}`} />
                    </div>
                    <div className="w-28">
                      <span className="mb-1 block text-xs text-ink-2">Cost a part</span>
                      <Input name="unitCost" type="number" step="0.0001" min="0" defaultValue={st.costEach || ""} aria-label={`Cost a part for ${st.name}`} />
                    </div>
                    <SubmitButton variant="secondary">Send out</SubmitButton>
                  </ActionForm>
                ) : (
                  <p className="text-sm text-ink-3">{onFloor ? "Not sent yet." : `Release ${woNumber} to send it out.`}</p>
                )
              ) : null}
            </div>
          );
        })}
        {loose.length ? <div className="space-y-2">{loose.map(row)}</div> : null}
      </div>
    </Card>
  );
}
