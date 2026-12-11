import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, asc, eq, inArray } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { attachments, customers, items, leads, projects, quoteLines, quotes, vendors, workCenters } from "@/lib/db/schema";
import { orgModes, orgProfile } from "@/modules/platform/service";
import { projectFromQuoteAction } from "@/modules/projects/actions";
import { Card, DL, PageHeader, StatusBadge } from "@/components/ui/page";
import { Button, LinkButton } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select } from "@/components/ui/fields";
import { acceptQuoteAction, deleteQuoteAction, lineDrawingAction, quoteStatusAction } from "@/modules/sales/actions";
import { lineAmount } from "@/modules/sales/service";
import { partHistories, hoursVariance, type PartHistory } from "@/modules/sales/history";
import { DeleteCard } from "@/components/forms/delete-card";
import { SendDocumentCard } from "@/components/forms/send-document";
import { fmtDate, fmtDay, fmtMoney, fmtQty, fmtUnitPrice } from "@/lib/money";
import { quoteShipDates, shipDateWords } from "@/modules/schedule/service";
import { quoteLeadTimesAction } from "@/modules/schedule/actions";

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db
    .select({ q: quotes, customer: customers })
    .from(quotes)
    .innerJoin(customers, eq(customers.id, quotes.customerId))
    .where(and(eq(quotes.id, id), eq(quotes.orgId, ctx.orgId)));
  if (!row) notFound();
  const { q, customer } = row;
  const lines = await db
    .select({ l: quoteLines, sku: items.sku, rev: items.revision, type: items.type })
    .from(quoteLines)
    .leftJoin(items, eq(items.id, quoteLines.itemId))
    .where(eq(quoteLines.quoteId, q.id))
    .orderBy(asc(quoteLines.lineNo));
  const lineIds = lines.map(({ l }) => l.id);
  const itemIds = lines.map(({ l }) => l.itemId).filter((x): x is string => !!x);
  const [files, partFiles, histories, profile, wcs, vs] = await Promise.all([
    lineIds.length ? db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "quote-line"), inArray(attachments.entityId, lineIds))) : Promise.resolve([]),
    itemIds.length ? db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "item"), inArray(attachments.entityId, itemIds), eq(attachments.current, true), eq(attachments.kind, "drawing"))) : Promise.resolve([]),
    q.status === "accepted" ? Promise.resolve({} as Record<string, PartHistory>) : partHistories(db, ctx.orgId, itemIds),
    orgProfile(db, ctx.orgId),
    db.select({ id: workCenters.id, code: workCenters.code }).from(workCenters).where(eq(workCenters.orgId, ctx.orgId)),
    db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.orgId, ctx.orgId)),
  ]);
  const lead = q.leadId ? (await db.select({ id: leads.id, company: leads.company, stage: leads.stage }).from(leads).where(eq(leads.id, q.leadId)))[0] : undefined;
  const cost = lines.reduce((s, { l }) => s + Number(l.qty) * (Number(l.materialCost) + Number(l.laborCost) + Number(l.outsideCost) + Number(l.overheadCost)), 0);
  const margin = Number(q.subtotal) - cost;
  const editable = q.status === "draft" || q.status === "sent";
  const modes = await orgModes(db, ctx.orgId);
  const goods = modes.make || modes.stock || modes.sellOnline;
  const [project] = await db.select({ id: projects.id, number: projects.number }).from(projects).where(and(eq(projects.orgId, ctx.orgId), eq(projects.quoteId, q.id))).limit(1);
  // When it could ship if it were won today, from the load on the schedule.
  const ship = editable && modes.make ? await quoteShipDates(db, ctx.orgId, q.id) : null;
  const dated = ship?.lines.filter((l) => l.date) ?? [];
  // The lines that are parts: new ones (with a part number) and made ones.
  const parts = lines.filter(({ l, type }) => l.partNo || type === "make");
  const newParts = lines.filter(({ l }) => !l.itemId && l.partNo).length;
  const charges = lines.filter(({ l }) => !l.itemId && !l.partNo).length;
  const choices = lines.filter(({ l }) => l.breaks.length);
  const wcCode = (wid: string | null) => wcs.find((w) => w.id === wid)?.code ?? "";
  const vendorName = (vid: string | null) => vs.find((v) => v.id === vid)?.name ?? "a vendor";
  return (
    <>
      <PageHeader
        title={q.number}
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={q.status} />
            <span>
              {customer.name} · {fmtDate(q.quoteDate)}
              {q.validUntil ? ` · valid until ${fmtDate(q.validUntil)}` : ""}
            </span>
          </span>
        }
        crumbs={[{ href: "/quotes", label: "Quotes" }]}
        actions={
          <>
            <LinkButton href={`/print/quote/${q.id}`} variant="secondary">
              Print / PDF
            </LinkButton>
            {q.status !== "accepted" ? (
              <LinkButton href={`/quotes/${q.id}/edit`} variant="secondary">
                Edit
              </LinkButton>
            ) : null}
            {q.status === "draft" ? (
              <form action={quoteStatusAction}>
                <input type="hidden" name="id" value={q.id} />
                <input type="hidden" name="status" value="sent" />
                <Button type="submit" variant="secondary">
                  Mark sent
                </Button>
              </form>
            ) : null}
            {q.convertedOrderId ? <LinkButton href={`/orders/${q.convertedOrderId}`}>Open order</LinkButton> : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Lines" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Part</th>
                  <th>Description</th>
                  <th className="num">Qty</th>
                  <th className="num">Unit cost</th>
                  <th className="num">Margin</th>
                  <th className="num">Unit price</th>
                  <th className="num">Ext.</th>
                  {goods ? <th className="num">Lead</th> : null}
                </tr>
              </thead>
              <tbody>
                {lines.map(({ l, sku, rev }) => {
                  const unitCost = Number(l.materialCost) + Number(l.laborCost) + Number(l.outsideCost) + Number(l.overheadCost);
                  const h = l.itemId ? histories[l.itemId] : undefined;
                  const sale = h ? (h.byCustomer[customer.id] ?? h.lastSale) : null;
                  const job = h?.lastJob;
                  return (
                    <tr key={l.id} className="align-top">
                      <td className="text-ink-3">{l.lineNo}</td>
                      <td className="whitespace-nowrap">
                        {l.itemId ? (
                          <Link href={`/items/${l.itemId}`} className="text-brand hover:underline">
                            {sku}
                          </Link>
                        ) : l.partNo ? (
                          <span className="font-medium">{l.partNo}</span>
                        ) : (
                          <span className="text-ink-3">charge</span>
                        )}
                        {l.revision || rev ? <span className="ml-1 text-xs text-ink-3">rev {l.revision || rev}</span> : null}
                        {!l.itemId && l.partNo ? <div className="text-xs text-ink-3">new part</div> : null}
                      </td>
                      <td>
                        {l.description}
                        {l.estimate ? (
                          <div className="mt-0.5 text-xs text-ink-3">
                            {l.estimate.material.map((m) => `${m.description}${m.fromOne ? `, ${m.fromOne} from one` : ""}`).join("; ")}
                            {l.estimate.material.length && l.estimate.steps.length ? " · " : ""}
                            {l.estimate.steps.map((s) => (s.workCenterId ? `${wcCode(s.workCenterId)} ${s.setupHours ? `${fmtQty(s.setupHours)} h + ` : ""}${fmtQty(s.runMinutes)} min` : `${s.name} at ${vendorName(s.vendorId)} ${fmtMoney(s.outsideCost)}`)).join(" → ")}
                          </div>
                        ) : null}
                        {l.breaks.length ? (
                          <div className="mt-0.5 text-xs">
                            Also quoted: {l.breaks.map((b) => `${fmtQty(b.qty)} at ${fmtUnitPrice(b.unitPrice)}`).join(" · ")}
                          </div>
                        ) : null}
                        {sale || job ? (
                          <div className="mt-0.5 text-xs text-ink-3">
                            {sale ? (
                              <>
                                Last sold {fmtUnitPrice(sale.unitPrice)} for {fmtQty(sale.qty)} on{" "}
                                <Link href={`/orders/${sale.orderId}`} className="hover:underline">
                                  {sale.number}
                                </Link>
                              </>
                            ) : null}
                            {sale && job ? " · " : null}
                            {job ? (
                              <>
                                last job{" "}
                                <Link href={`/work-orders/${job.workOrderId}`} className="hover:underline">
                                  {job.number}
                                </Link>{" "}
                                estimated {fmtQty(job.estHours)} h, took {fmtQty(job.actualHours)} h{hoursVariance(job) ? ` (${hoursVariance(job)})` : ""}
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </td>
                      <td className="num">{fmtQty(l.qty)}</td>
                      <td className="num" title={unitCost ? `M ${fmtMoney(l.materialCost)} · L ${fmtMoney(l.laborCost)} · O ${fmtMoney(l.outsideCost)} · OH ${fmtMoney(l.overheadCost)}` : "No cost entered on this line"}>
                        {unitCost ? fmtMoney(unitCost) : <span className="text-ink-3">—</span>}
                      </td>
                      <td className="num">{unitCost && Number(l.unitPrice) ? `${(((Number(l.unitPrice) - unitCost) / Number(l.unitPrice)) * 100).toFixed(0)}%` : <span className="text-ink-3">—</span>}</td>
                      <td className="num">{fmtUnitPrice(l.unitPrice)}</td>
                      <td className="num">
                        {fmtMoney(lineAmount(Number(l.qty), Number(l.unitPrice), Number(l.discountPct)))}
                        {Number(l.discountPct) ? <span className="ml-1 text-xs text-ink-3">−{Number(l.discountPct)}%</span> : null}
                      </td>
                      {goods ? <td className="num">{l.leadTimeDays} d</td> : null}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={7} className="text-right font-medium">
                    Total{choices.length ? <span className="font-normal text-ink-3"> at the first quantity of each line</span> : null}
                  </td>
                  <td className="num font-semibold">{fmtMoney(q.subtotal)}</td>
                  {goods ? <td></td> : null}
                </tr>
              </tfoot>
            </table>
          </Card>
          {parts.length ? (
            <Card title="Drawings">
              <ul className="space-y-3 text-sm">
                {parts.map(({ l, sku, rev }) => {
                  const mine = files.filter((f) => f.entityId === l.id);
                  const onPart = l.itemId ? partFiles.filter((f) => f.entityId === l.itemId && !mine.some((m) => m.storageKey === f.storageKey)) : [];
                  return (
                    <li key={l.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3 last:border-0 last:pb-0">
                      <div className="min-w-0">
                        <div className="font-medium">
                          {l.partNo || sku} <span className="font-normal text-ink-3">rev {l.revision || rev || "A"}</span>
                        </div>
                        {[...mine, ...onPart].length ? (
                          <ul className="mt-1 space-y-0.5">
                            {[...mine, ...onPart].map((f) => (
                              <li key={f.id}>
                                <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className={f.current ? "text-brand hover:underline" : "text-ink-3 line-through"}>
                                  {f.filename}
                                </a>{" "}
                                <span className="text-xs text-ink-3">
                                  rev {f.revision}
                                  {f.entityType === "item" ? " · on the part" : ""}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-1 text-ink-3">No drawing yet.</p>
                        )}
                      </div>
                      {editable ? (
                        <div className="space-y-1">
                          <ActionForm action={lineDrawingAction} className="flex flex-wrap items-center gap-2">
                            <input type="hidden" name="lineId" value={l.id} />
                            <input name="file" type="file" className="w-56 text-sm" aria-label={`Drawing for ${l.partNo || sku}`} required />
                            <input name="revision" placeholder="Rev" defaultValue={l.revision || rev || "A"} className="w-14 rounded border border-line bg-white px-2 py-1 text-sm" aria-label="Drawing revision" />
                            <SubmitButton size="sm" variant="secondary">
                              Attach
                            </SubmitButton>
                          </ActionForm>
                          {profile.sample && !mine.length ? (
                            <ActionForm action={lineDrawingAction} className="text-xs text-ink-3">
                              <input type="hidden" name="lineId" value={l.id} />
                              <input type="hidden" name="sample" value="1" />
                              No drawing to hand?{" "}
                              <button type="submit" className="text-brand hover:underline">
                                Use a sample drawing
                              </button>
                            </ActionForm>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 text-xs text-ink-3">A drawing on a line goes to the part when the quote is won, and from the part to its jobs.</p>
            </Card>
          ) : null}
          {q.notes ? (
            <Card title="Notes">
              <p className="whitespace-pre-wrap text-sm">{q.notes}</p>
            </Card>
          ) : null}
        </div>
        <div className="space-y-4">
          <Card title="Summary">
            <DL
              rows={[
                [
                  "Customer",
                  <Link key="c" href={`/customers/${customer.id}`} className="text-brand hover:underline">
                    {customer.name}
                  </Link>,
                ],
                ["RFQ", q.customerRfq],
                [
                  "Project",
                  project ? (
                    <Link key="p" href={`/projects/${project.id}`} className="text-brand hover:underline">
                      {project.number}
                    </Link>
                  ) : null,
                ],
                [
                  "Lead",
                  lead ? (
                    <Link key="l" href={`/crm/${lead.id}`} className="text-brand hover:underline">
                      {lead.company} · {lead.stage}
                    </Link>
                  ) : null,
                ],
                ["Estimated cost", cost > 0 ? fmtMoney(cost) : "not costed"],
                ["Gross margin", cost > 0 ? `${fmtMoney(margin)} (${q.subtotal ? ((margin / Number(q.subtotal)) * 100).toFixed(0) : 0}%)` : null],
                ["Revision", q.revision],
                ["Attention", q.contactName],
                ["Quote discount", Number(q.discountPct) ? `${Number(q.discountPct)}%` : null],
                ["Lost reason", q.lostReason],
              ]}
            />
          </Card>
          {editable && modes.serve ? (
            <Card title={goods ? "Won it as a project?" : "Won it?"}>
              <ActionForm action={projectFromQuoteAction} className="space-y-2">
                <input type="hidden" name="id" value={q.id} />
                <Select name="billing" defaultValue="fixed">
                  <option value="fixed">Fixed price: bill the quoted total in stages</option>
                  <option value="tm">Time & materials: bill hours and expenses</option>
                </Select>
                <Input name="customerPo" placeholder="Customer PO number (optional)" />
                <Input name="dueDate" type="date" />
                <SubmitButton className="w-full">Accept and start a project</SubmitButton>
              </ActionForm>
              <p className="mt-2 text-xs text-ink-3">The quote total becomes the budget and each line becomes a task.</p>
            </Card>
          ) : null}
          {ship && dated.length ? (
            <Card title="When could it ship">
              <ul className="space-y-2 text-sm" data-ship-dates>
                {dated.map((l) => (
                  <li key={l.lineId} data-line={l.lineNo}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span>
                        <span className="text-ink-3">{l.lineNo}</span> {l.label} × {fmtQty(l.qty)}
                      </span>
                      <span className={`font-medium ${l.longer ? "text-warn" : ""}`} data-ship={l.date!.shipOn}>
                        {fmtDay(l.date!.shipOn)} · {l.date!.days} {l.date!.days === 1 ? "day" : "days"}
                      </span>
                    </div>
                    <div className="text-xs text-ink-3">
                      {shipDateWords(l.date!)} {l.date!.days !== l.quotedDays ? <span className={l.longer ? "text-warn" : ""}>Quoted at {l.quotedDays} days.</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-ink-3">If it were ordered today, with the jobs already on the schedule. A lead time is counted in days from today.</p>
              {dated.some((l) => l.date!.days !== l.quotedDays) ? (
                <ActionForm action={quoteLeadTimesAction} className="mt-2">
                  <input type="hidden" name="id" value={q.id} />
                  <SubmitButton variant="secondary" className="w-full">
                    Use these lead times
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </Card>
          ) : null}
          {editable ? (
            <>
              {goods ? (
                <Card title="Won it?">
                  <ActionForm action={acceptQuoteAction} className="space-y-2">
                    <input type="hidden" name="id" value={q.id} />
                    <Input name="customerPo" placeholder="Customer PO number (optional)" />
                    {ship ? (
                      <label className="block text-sm">
                        <span className="text-ink-2">Promise date</span>
                        {/* Keyed on the date: an input already on screen keeps what it shows when only its default changes. */}
                        <Input key={ship.promise} name="promisedDate" type="date" defaultValue={ship.promise} min={ship.today} />
                        <input type="hidden" name="offered" value={ship.promise} />
                        <span className="mt-1 block text-xs text-ink-3">
                          {ship.shipOn && ship.shipOn > ship.quotedBy
                            ? `The load today puts it at ${fmtDay(ship.shipOn)}, after the lead time quoted (${fmtDay(ship.quotedBy)}).`
                            : ship.shipOn
                              ? `The lead time quoted. The load today would allow ${fmtDay(ship.shipOn)}.`
                              : "The lead time quoted."}{" "}
                          Left as it is, it is worked out again for the quantities won.
                        </span>
                      </label>
                    ) : null}
                    {choices.map(({ l, sku }) => (
                      <label key={l.id} className="block text-sm">
                        <span className="text-ink-2">
                          Line {l.lineNo} {l.partNo || sku}: quantity ordered
                        </span>
                        <Select name={`qty_${l.id}`} defaultValue={String(Number(l.qty))}>
                          {[{ qty: Number(l.qty), unitPrice: Number(l.unitPrice) }, ...l.breaks].sort((a, b) => a.qty - b.qty).map((b) => (
                            <option key={b.qty} value={String(b.qty)}>
                              {fmtQty(b.qty)} at {fmtUnitPrice(b.unitPrice)} each
                            </option>
                          ))}
                        </Select>
                      </label>
                    ))}
                    <SubmitButton className="w-full">{modes.make ? "Won it: make the order and the jobs" : "Accept and create sales order"}</SubmitButton>
                  </ActionForm>
                  <p className="mt-2 text-xs text-ink-3">
                    {newParts ? `${newParts === 1 ? "The new part becomes an item" : `The ${newParts} new parts become items`} with the routing and material from the estimate. ` : ""}
                    {charges ? `${charges === 1 ? "The charge becomes a service item" : "Charges become service items"} the first time. ` : ""}
                    The order is confirmed after the credit check{modes.make ? ", and each made part gets its work order" : ""}.
                  </p>
                </Card>
              ) : null}
              <Card title="Lost it?">
                <form action={quoteStatusAction} className="flex gap-2">
                  <input type="hidden" name="id" value={q.id} />
                  <input type="hidden" name="status" value="lost" />
                  <Input name="reason" placeholder="Reason (price, lead time…)" />
                  <Button type="submit" variant="danger">
                    Mark lost
                  </Button>
                </form>
              </Card>
            </>
          ) : null}
          {q.status === "draft" || q.status === "sent" ? <SendDocumentCard orgId={ctx.orgId} kind="quote" id={q.id} returnTo={`/quotes/${q.id}`} title="Email the quote" /> : null}
          {q.status !== "accepted" ? <DeleteCard action={deleteQuoteAction} id={q.id} label={q.number} /> : null}
        </div>
      </div>
    </>
  );
}

