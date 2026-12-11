import Link from "@/components/ui/link";
import { Card, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { sendPaperworkAction } from "@/modules/messages/actions";
import type { Paperwork } from "@/modules/trace/service";
import { fmtDate } from "@/lib/money";

/**
 * Everything an auditor or a customer asks for about a shipment, each one
 * click away: the mill certs of the heats in it, the certs from its outside
 * vendors, the inspection records, and what is not on file.
 */
export function PaperworkCard({ shipmentId, paper, publicHref, customerEmail, sent, maySend }: { shipmentId: string; paper: Paperwork; publicHref: string; customerEmail: string | null; sent: string[]; maySend: boolean }) {
  const none = !paper.mill.length && !paper.vendor.length && !paper.inspections.length;
  return (
    <Card
      title="Paperwork"
      actions={
        <span className="text-xs">
          <Link href={`/print/coc/${shipmentId}`} className="text-brand hover:underline">
            Certificate of conformance
          </Link>
          {" · "}
          <Link href={`/print/packlist/${shipmentId}`} className="text-brand hover:underline">
            Pack list
          </Link>
        </span>
      }
    >
      <div className="space-y-4 text-sm" data-paperwork>
        {none ? <p className="text-ink-3">No certs or inspections are tied to what is on this shipment. They follow from the heat numbers typed at receiving, the outside POs raised from the job and the inspections recorded on it.</p> : null}
        {paper.mill.length ? (
          <div>
            <div className="mb-1 text-xs font-semibold uppercase text-ink-3">Mill certs</div>
            <ul className="space-y-1" data-mill-certs>
              {paper.mill.map((f) => (
                <li key={f.id}>
                  <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline" data-cert="mill">
                    {f.filename}
                  </a>{" "}
                  <span className="text-ink-3">
                    {f.sku}, heat {f.lot}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {paper.vendor.length ? (
          <div>
            <div className="mb-1 text-xs font-semibold uppercase text-ink-3">Outside vendors&apos; certs</div>
            <ul className="space-y-1" data-vendor-certs>
              {paper.vendor.map((f) => (
                <li key={f.id}>
                  <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline" data-cert="vendor">
                    {f.filename}
                  </a>{" "}
                  <span className="text-ink-3">
                    {f.step}, {f.vendor} ({f.po})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {paper.inspections.length ? (
          <div>
            <div className="mb-1 text-xs font-semibold uppercase text-ink-3">Inspection records</div>
            <ul className="space-y-1" data-inspection-records>
              {paper.inspections.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-x-2">
                  <Link href={`/print/inspection/${i.id}`} className="font-medium text-brand hover:underline" data-inspection-report>
                    {i.plan}
                  </Link>
                  <StatusBadge status={i.result} />
                  <span className="text-ink-3">
                    {i.job} ({i.sku}) · {fmtDate(i.at)}
                    {i.by ? ` · ${i.by}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {paper.missing.length ? (
          <div className="rounded border border-warn/30 bg-warn-soft px-3 py-2 text-warn" data-paperwork-missing>
            <div className="mb-1 font-medium">Not on file</div>
            <ul className="list-disc space-y-0.5 pl-5">
              {paper.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {!none ? (
          <div className="border-t border-line pt-3">
            <div className="mb-1 text-xs font-semibold uppercase text-ink-3">Send it with the shipment</div>
            {maySend ? (
              <ActionForm action={sendPaperworkAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={shipmentId} />
                <div className="min-w-56 flex-1">
                  <Input name="to" type="email" required defaultValue={customerEmail ?? ""} placeholder="Customer's email" aria-label="Send the paperwork to" />
                </div>
                <SubmitButton variant="secondary">Email the certificate and records</SubmitButton>
              </ActionForm>
            ) : null}
            <p className="mt-2 text-xs text-ink-3">
              One link opens the certificate and, from it, each cert and inspection report above.{" "}
              <a href={publicHref} target="_blank" rel="noreferrer" className="text-brand hover:underline" data-paperwork-link>
                See what the customer opens
              </a>
              .
            </p>
            {sent.length ? (
              <div className="mt-2 space-y-0.5 text-xs text-ink-2" data-paperwork-sent>
                {sent.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
