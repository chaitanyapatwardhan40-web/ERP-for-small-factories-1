import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { attachments, bomRevisions, customers, employees, inspectionPlans, items, laborEntries, purchaseOrders, salesOrderLines, salesOrders, vendors, workCenters, workOrderMaterials, workOrderOperations, workOrders } from "@/lib/db/schema";
import { pickEmployees, pickLocations } from "@/lib/pick";
import { onHand } from "@/modules/inventory/service";
import { Badge, Card, DL, PageHeader, StatusBadge } from "@/components/ui/page";
import { Button, LinkButton } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select, Textarea } from "@/components/ui/fields";
import { cancelWorkOrderAction, completeWorkOrderAction, deleteWorkOrderAction, issueAllAction, issueMaterialAction, recordLaborAction, releaseWorkOrderAction, updateWorkOrderAction } from "@/modules/production/actions";
import { AttachmentsCard } from "@/components/forms/attachments";
import { DeleteCard } from "@/components/forms/delete-card";
import { fmtDate, fmtDateTime, fmtDay, fmtMoney, fmtQty, fmtUnitPrice, fmtCost } from "@/lib/money";
import { loadSchedule } from "@/modules/schedule/service";
import { MarginCard } from "@/components/margin-card";
import { workOrderMargin } from "@/modules/reports/margin";
import { jobTrace } from "@/modules/trace/service";
import { OutsideCard } from "@/components/trace/outside-card";
import { InspectionsCard } from "@/components/trace/inspections-card";
import { CertLinks } from "@/components/trace/cert-upload";
import { qtyWords } from "@/lib/units";
import { nextSerial, serialWords, serialsOfJob } from "@/modules/contract/serials";

export default async function WorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db.select({ wo: workOrders, item: items }).from(workOrders).innerJoin(items, eq(items.id, workOrders.itemId)).where(and(eq(workOrders.id, id), eq(workOrders.orgId, ctx.orgId)));
  if (!row) notFound();
  const { wo, item } = row;
  const [ops, mats, labor, emps, locs, pos, docs, soLine, drawings] = await Promise.all([
    db.select({ op: workOrderOperations, wc: workCenters.name }).from(workOrderOperations).leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId)).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq)),
    db.select({ m: workOrderMaterials, sku: items.sku, name: items.name, avgCost: items.avgCost, uom: items.uom, trackLots: items.trackLots, owner: customers.name }).from(workOrderMaterials).innerJoin(items, eq(items.id, workOrderMaterials.itemId)).leftJoin(customers, eq(customers.id, items.ownerCustomerId)).where(eq(workOrderMaterials.workOrderId, wo.id)),
    db.select({ l: laborEntries, emp: employees.name, opName: workOrderOperations.name }).from(laborEntries).innerJoin(employees, eq(employees.id, laborEntries.employeeId)).innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId)).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(desc(laborEntries.startedAt)),
    pickEmployees(db, ctx.orgId),
    pickLocations(db, ctx.orgId),
    db.select().from(purchaseOrders).where(eq(purchaseOrders.workOrderId, wo.id)),
    db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "work-order"), eq(attachments.entityId, wo.id))),
    wo.salesOrderLineId ? db.select({ l: salesOrderLines, o: salesOrders }).from(salesOrderLines).innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId)).where(eq(salesOrderLines.id, wo.salesOrderLineId)).then((r) => r[0]) : Promise.resolve(undefined),
    // The part's current drawings: the job is made to them.
    db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "item"), eq(attachments.entityId, item.id), eq(attachments.kind, "drawing"), eq(attachments.current, true))),
  ]);
  const stock = await Promise.all(mats.map((m) => onHand(db, ctx.orgId, m.m.itemId)));
  // The paper trail: the heats issued, what went outside and came back, and the inspections.
  const outsideOps = ops.filter((o) => o.op.outsideVendorId);
  const [trace, outsideVendors, plans] = await Promise.all([
    jobTrace(db, ctx.orgId, wo.id),
    outsideOps.length ? db.select({ id: vendors.id, name: vendors.name, lead: vendors.leadTimeDays }).from(vendors).where(inArray(vendors.id, outsideOps.map((o) => o.op.outsideVendorId as string))) : Promise.resolve([]),
    db
      .select()
      .from(inspectionPlans)
      .where(and(eq(inspectionPlans.orgId, ctx.orgId), inArray(inspectionPlans.stage, ["in_process", "final"]), or(isNull(inspectionPlans.itemId), eq(inspectionPlans.itemId, item.id))))
      .orderBy(desc(inspectionPlans.stage), asc(inspectionPlans.name)),
  ]);
  // The bill of materials revision the job was released with, and the one in force now.
  const revs = await db.select({ id: bomRevisions.id, rev: bomRevisions.rev, status: bomRevisions.status }).from(bomRevisions).where(and(eq(bomRevisions.orgId, ctx.orgId), eq(bomRevisions.itemId, item.id))).orderBy(asc(bomRevisions.createdAt));
  const builtTo = revs.find((r) => r.id === wo.bomRevisionId) ?? null;
  const inForce = revs.find((r) => r.status === "active") ?? null;
  // Serial numbers: what the units were given, or the next one when they are still to be made.
  const [units, nextNumber] = item.trackSerials ? await Promise.all([serialsOfJob(db, ctx.orgId, wo.id), nextSerial(db, ctx.orgId, item.id)]) : [[], null];
  // What goes out is what the step before made good; the whole job when nothing is reported yet.
  const goodSoFar = (seq: number) => {
    const before = ops.filter((o) => o.op.seq < seq && !o.op.outsideVendorId && Number(o.op.qtyComplete) > 0);
    return before.length ? Number(before[before.length - 1].op.qtyComplete) : Number(wo.qty) - Number(wo.qtyScrap);
  };
  const firstOut = outsideOps.find((o) => o.op.status !== "complete");
  const onFloor = ["released", "in_progress"].includes(wo.status);
  // When its open steps will run, from the schedule.
  const plan = onFloor || wo.status === "planned" ? ((await loadSchedule(db, ctx.orgId)).byJob.get(wo.id) ?? null) : null;
  const planned = new Map((plan?.steps ?? []).map((st) => [st.opId, st]));
  const stockLocs = locs.filter((l) => l.type !== "wip");
  const cost = Number(wo.materialCost) + Number(wo.laborCost) + Number(wo.outsideCost) + Number(wo.overheadCost);
  const margin = wo.status === "cancelled" ? null : await workOrderMargin(db, ctx.orgId, wo.id);
  const plannedHours = ops.reduce((s, o) => s + Number(o.op.plannedSetupHours) + Number(o.op.plannedRunHours), 0);
  const actualHours = ops.reduce((s, o) => s + Number(o.op.actualHours), 0);
  const remaining = Number(wo.qty) - Number(wo.qtyComplete) - Number(wo.qtyScrap);
  // A part belongs to the step it is used at (the last step when none is set); a backflush step issues its parts as it reports.
  const lastSeq = ops.length ? ops[ops.length - 1].op.seq : null;
  const flagged = new Set(ops.filter((o) => o.op.backflush).map((o) => o.op.seq));

  return (
    <>
      <PageHeader
        title={wo.number}
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={wo.status} />
            <span>
              <Link href={`/items/${item.id}`} className="text-brand hover:underline">
                {item.sku}
              </Link>{" "}
              {item.name} · {fmtQty(wo.qty)} {item.uom} · due {fmtDate(wo.dueDate) || "—"} · priority {wo.priority}
            </span>
          </span>
        }
        crumbs={[{ href: "/work-orders", label: "Work orders" }]}
        actions={
          <>
            <LinkButton href={`/print/traveler/${wo.id}`} variant="secondary">
              Traveler
            </LinkButton>
            {["planned", "released", "in_progress"].includes(wo.status) && mats.length ? (
              <LinkButton href={`/work-orders/${wo.id}/kit`} variant="secondary">
                Pick the kit
              </LinkButton>
            ) : null}
            {["released", "in_progress"].includes(wo.status) ? (
              <LinkButton href={`/print/pick/wo/${wo.id}`} variant="secondary">
                Pick list
              </LinkButton>
            ) : null}
            {wo.status === "planned" ? (
              <>
                <form action={releaseWorkOrderAction}>
                  <input type="hidden" name="id" value={wo.id} />
                  <Button type="submit">Release to floor</Button>
                </form>
                <form action={cancelWorkOrderAction}>
                  <input type="hidden" name="id" value={wo.id} />
                  <Button type="submit" variant="danger">
                    Cancel
                  </Button>
                </form>
              </>
            ) : null}
            {onFloor ? (
              <LinkButton href={`/purchasing/new?workOrderId=${wo.id}`} variant="secondary">
                Outside processing PO
              </LinkButton>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card
            title="Operations"
            padded={false}
            actions={
              plan ? (
                <span className="text-xs text-ink-2" data-job-plan>
                  {plan.waitsUntil ? `${plan.waitsFor === "held" ? "Held" : `Waits for ${plan.waitsFor}`} until ${fmtDay(plan.waitsUntil)}. ` : ""}
                  Done <span className={plan.daysLate > 0 ? "font-medium text-bad" : "font-medium text-ink"}>{fmtDay(plan.finishOn)}</span>, can ship {fmtDay(plan.shipOn)}
                  {plan.daysLate > 0 ? (
                    <>
                      {" "}
                      <Badge tone="bad">
                        {plan.daysLate} {plan.daysLate === 1 ? "day" : "days"} late
                      </Badge>
                    </>
                  ) : null}{" "}
                  ·{" "}
                  <Link href="/schedule" className="text-brand hover:underline">
                    Schedule
                  </Link>
                </span>
              ) : null
            }
          >
            <table className="data">
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Operation</th>
                  <th>Work center</th>
                  {plan ? <th>When</th> : null}
                  <th className="num">Planned h</th>
                  <th className="num">Actual h</th>
                  <th className="num">Good</th>
                  <th className="num">Scrap</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {ops.map(({ op, wc }) => (
                  <tr key={op.id}>
                    <td className="text-ink-3">{op.seq}</td>
                    <td>
                      <div className="font-medium">
                        {op.name} {op.backflush ? <Badge tone="info">backflush</Badge> : null}
                      </div>
                      {op.instructions ? <div className="text-xs text-ink-3">{op.instructions}</div> : null}
                    </td>
                    <td>{op.outsideVendorId ? (planned.get(op.id)?.vendor ?? "Outside") : wc ?? "—"}</td>
                    {plan ? (
                      <td className="whitespace-nowrap text-ink-2" data-step-when={op.seq}>
                        {(() => {
                          const st = planned.get(op.id);
                          if (!st) return op.status === "complete" ? "done" : "—";
                          if (st.vendor) return st.out ? `back ${fmtDay(st.endOn)}` : `${fmtDay(st.startOn)}, back ${fmtDay(st.endOn)}`;
                          return st.startOn === st.endOn ? fmtDay(st.endOn) : `${fmtDay(st.startOn)} to ${fmtDay(st.endOn)}`;
                        })()}
                      </td>
                    ) : null}
                    <td className="num">{fmtQty(Number(op.plannedSetupHours) + Number(op.plannedRunHours))}</td>
                    <td className="num">{fmtQty(op.actualHours)}</td>
                    <td className="num">{fmtQty(op.qtyComplete)}</td>
                    <td className="num">{fmtQty(op.qtyScrap)}</td>
                    <td>
                      <StatusBadge status={op.status} />
                    </td>
                  </tr>
                ))}
                {!ops.length ? (
                  <tr>
                    <td colSpan={plan ? 9 : 8} className="text-ink-3">
                      No routing on this item. Add operations on the item to get a traveler and labour tracking.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
          <Card title="Materials" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Component</th>
                  <th className="num">Required</th>
                  <th className="num">Issued</th>
                  <th>Heat / lot</th>
                  <th className="num">In stock</th>
                  <th className="num">Short</th>
                  <th className="num">Avg cost</th>
                </tr>
              </thead>
              <tbody>
                {mats.map(({ m, sku, name, avgCost, uom, trackLots, owner }, i) => {
                  const short = Number(m.qtyRequired) - Number(m.qtyIssued) > stock[i];
                  const step = m.opSeq ?? lastSeq;
                  const used = (trace?.materials ?? []).filter((t) => t.itemId === m.itemId);
                  return (
                    <tr key={m.id}>
                      <td>
                        <Link href={`/items/${m.itemId}`} className="text-brand hover:underline">
                          {sku}
                        </Link>{" "}
                        <span className="text-ink-3">{name}</span>
                        {owner ? (
                          <span className="ml-1">
                            <Badge tone="info">supplied by {owner}</Badge>
                          </span>
                        ) : null}
                        {ops.length > 1 && step !== null ? <span className="ml-1 text-xs text-ink-3">· step {step}</span> : null}
                        {step !== null && flagged.has(step) ? (
                          <span className="ml-1">
                            <Badge tone="info">issued as step {step} reports</Badge>
                          </span>
                        ) : null}
                      </td>
                      <td className="num">
                        {fmtQty(m.qtyRequired)} <span className="text-ink-3">{uom}</span>
                      </td>
                      <td className={`num ${Number(m.qtyIssued) >= Number(m.qtyRequired) ? "text-good" : ""}`}>{fmtQty(m.qtyIssued)}</td>
                      <td className="text-sm" data-lots={sku}>
                        {used.map((t) => (
                          <div key={t.lot ?? "none"}>
                            {t.lot && t.lotId ? (
                              <Link href={`/lots/${t.lotId}`} className="whitespace-nowrap text-brand hover:underline">
                                {t.lot}
                              </Link>
                            ) : (
                              <span className={trackLots ? "text-warn" : "text-ink-3"}>{t.lot ?? (trackLots ? "no lot number" : "")}</span>
                            )}
                            {used.length > 1 || t.lot ? <span className="whitespace-nowrap text-ink-3"> {qtyWords(t.qty, uom)}</span> : null}
                            {t.lot ? (
                              <span className="ml-1 whitespace-nowrap text-xs">
                                <CertLinks files={t.certs} empty={t.madeOn || owner ? null : <span className="text-warn">no cert</span>} />
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </td>
                      <td className={`num ${short && Number(m.qtyIssued) < Number(m.qtyRequired) ? "text-warn" : ""}`}>{fmtQty(stock[i])}</td>
                      <td className="num">
                        {short && owner ? (
                          <span className="text-bad" title={`${owner} supplies this part: it is theirs to send, not yours to buy`}>
                            {fmtQty(Math.max(0, Number(m.qtyRequired) - Number(m.qtyIssued) - stock[i]))}
                          </span>
                        ) : short ? (
                          <Link href={`/purchasing/new?itemId=${m.itemId}&qty=${Math.max(0, Number(m.qtyRequired) - Number(m.qtyIssued) - stock[i])}`} className="text-bad hover:underline">
                            {fmtQty(Math.max(0, Number(m.qtyRequired) - Number(m.qtyIssued) - stock[i]))}
                          </Link>
                        ) : (
                          <span className="text-ink-3">—</span>
                        )}
                      </td>
                      <td className="num">{owner ? <span className="text-ink-3">theirs</span> : fmtCost(avgCost)}</td>
                    </tr>
                  );
                })}
                {!mats.length ? (
                  <tr>
                    <td colSpan={7} className="text-ink-3">
                      No BOM on this item.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            {onFloor && mats.length ? (
              <div className="space-y-3 border-t border-line p-3">
                <ActionForm action={issueAllAction} className="flex max-w-xl items-end gap-2">
                  <input type="hidden" name="workOrderId" value={wo.id} />
                  <div className="flex-1">
                    <span className="mb-1 block text-xs text-ink-2">{flagged.size ? "Issue everything still required (but backflushed parts) from" : "Issue everything still required from"}</span>
                    <Select name="locationId" defaultValue={stockLocs[0]?.id ?? ""}>
                      {stockLocs.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.code} · {l.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <SubmitButton>Issue all</SubmitButton>
                </ActionForm>
                <ActionForm action={issueMaterialAction} className="flex max-w-3xl flex-wrap items-end gap-2">
                  <input type="hidden" name="workOrderId" value={wo.id} />
                  <div className="min-w-48 flex-1">
                    <span className="mb-1 block text-xs text-ink-2">Or issue one component</span>
                    <Select name="itemId" defaultValue={mats[0]?.m.itemId ?? ""}>
                      {mats.map(({ m, sku }) => (
                        <option key={m.id} value={m.itemId}>
                          {sku}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="w-24">
                    <span className="mb-1 block text-xs text-ink-2">Qty</span>
                    <Input name="qty" type="number" step="0.0001" required />
                  </div>
                  <div className="w-36">
                    <span className="mb-1 block text-xs text-ink-2">Heat / lot</span>
                    <Input name="lotNumber" placeholder="oldest first" aria-label="Heat or lot to issue from" />
                  </div>
                  <div className="w-32">
                    <span className="mb-1 block text-xs text-ink-2">From</span>
                    <Select name="locationId" defaultValue={stockLocs[0]?.id ?? ""}>
                      {stockLocs.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.code}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <SubmitButton variant="secondary">Issue</SubmitButton>
                </ActionForm>
              </div>
            ) : null}
          </Card>
          <OutsideCard
            woId={wo.id}
            woNumber={wo.number}
            steps={outsideOps.map(({ op }) => {
              const v = outsideVendors.find((x) => x.id === op.outsideVendorId);
              return { id: op.id, seq: op.seq, name: op.name, vendorId: op.outsideVendorId as string, vendor: v?.name ?? "Vendor", leadDays: v?.lead ?? 5, costEach: Number(op.outsideCostPerUnit), status: op.status, qtyComplete: Number(op.qtyComplete) };
            })}
            sent={trace?.outside ?? []}
            defaultQty={firstOut ? goodSoFar(firstOut.op.seq) : Number(wo.qty)}
            onFloor={onFloor}
            mayBuy={can(ctx.role, "purchasing.edit")}
            mayAttach={can(ctx.role, "documents.edit")}
          />
          {wo.status !== "cancelled" ? (
            <InspectionsCard woId={wo.id} itemId={item.id} plans={plans.map((p) => ({ id: p.id, name: p.name, stage: p.stage, sampleSize: p.sampleSize, checklist: p.checklist }))} done={trace?.inspections ?? []} open={wo.status !== "planned"} mayInspect={can(ctx.role, "quality.edit")} />
          ) : null}
          {onFloor && ops.length ? (
            <Card title="Record labour (manual entry)">
              <ActionForm action={recordLaborAction} className="grid grid-cols-2 gap-2 md:grid-cols-6">
                <input type="hidden" name="workOrderId" value={wo.id} />
                <div className="md:col-span-2">
                  <span className="mb-1 block text-xs text-ink-2">Operation</span>
                  <Select name="operationId" defaultValue={ops.find((o) => o.op.status !== "complete")?.op.id ?? ops[0].op.id}>
                    {ops.map(({ op }) => (
                      <option key={op.id} value={op.id}>
                        {op.seq} · {op.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <span className="mb-1 block text-xs text-ink-2">Employee</span>
                  <Select name="employeeId" defaultValue={emps[0]?.id ?? ""}>
                    {emps.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <span className="mb-1 block text-xs text-ink-2">Hours</span>
                  <Input name="hours" type="number" step="0.01" required />
                </div>
                <div>
                  <span className="mb-1 block text-xs text-ink-2">Good qty</span>
                  <Input name="qtyGood" type="number" step="0.0001" />
                </div>
                <div>
                  <span className="mb-1 block text-xs text-ink-2">Scrap qty</span>
                  <Input name="qtyScrap" type="number" step="0.0001" />
                </div>
                <label className="flex items-center gap-2 text-sm md:col-span-4">
                  <input type="checkbox" name="operationComplete" /> Operation finished
                </label>
                <div className="md:col-span-2">
                  <SubmitButton variant="secondary" className="w-full">
                    Record
                  </SubmitButton>
                </div>
              </ActionForm>
              {!emps.length ? (
                <p className="mt-2 text-xs text-warn">
                  No employees yet.{" "}
                  <Link href="/people" className="underline">
                    Add people
                  </Link>{" "}
                  with an hourly rate first.
                </p>
              ) : null}
            </Card>
          ) : null}
          {labor.length ? (
            <Card title="Labour log" padded={false}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Who</th>
                    <th>Operation</th>
                    <th>Start</th>
                    <th>End</th>
                    <th className="num">Hours</th>
                    <th className="num">Good</th>
                    <th className="num">Scrap</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {labor.map(({ l, emp, opName }) => (
                    <tr key={l.id}>
                      <td>{emp}</td>
                      <td>{opName}</td>
                      <td>{fmtDateTime(l.startedAt)}</td>
                      <td>{l.endedAt ? fmtDateTime(l.endedAt) : <span className="text-warn">clocked in</span>}</td>
                      <td className="num">{fmtQty(l.hours)}</td>
                      <td className="num">{fmtQty(l.qtyGood)}</td>
                      <td className="num">{fmtQty(l.qtyScrap)}</td>
                      <td className="num">{fmtMoney(Number(l.hours) * Number(l.hourlyRate))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ) : null}
          {margin ? <MarginCard m={margin} note={soLine ? "Price is the sales order line's. Estimated cost is the item's cost build-up at the job's quantity, the setup shared by the job." : "Made for stock: price is the item's list price. Estimated cost is the item's cost build-up at the job's quantity, the setup shared by the job."} /> : null}
        </div>
        <div className="space-y-4">
          <Card title="Job cost">
            <DL
              rows={[
                ["Material", fmtMoney(wo.materialCost)],
                ["Labour", fmtMoney(wo.laborCost)],
                ["Outside", fmtMoney(wo.outsideCost)],
                ["Overhead", fmtMoney(wo.overheadCost)],
                ["Total so far", <strong key="t">{fmtMoney(cost)}</strong>],
                ["Per unit (planned qty)", fmtMoney(Number(wo.qty) ? cost / Number(wo.qty) : 0)],
                ["Standard cost", fmtMoney(item.standardCost)],
                [
                  "Drawing",
                  drawings.length
                    ? drawings.map((d) => (
                        <a key={d.id} href={`/api/files/${d.id}`} target="_blank" rel="noreferrer" className="mr-2 text-brand hover:underline">
                          {d.filename} rev {d.revision}
                        </a>
                      ))
                    : `rev ${item.revision}, none attached`,
                ],
                [
                  "Bill of materials",
                  builtTo ? (
                    <span key="bom" data-bom-rev>
                      rev {builtTo.rev}
                      {inForce && inForce.id !== builtTo.id ? (
                        ["complete", "closed"].includes(wo.status) ? (
                          <span className="text-ink-3"> · rev {inForce.rev} is in force now</span>
                        ) : (
                          <span className="text-warn"> · rev {inForce.rev} is in force now; this job keeps rev {builtTo.rev}</span>
                        )
                      ) : null}
                    </span>
                  ) : (
                    "none"
                  ),
                ],
                ["Hours planned / actual", `${fmtQty(plannedHours)} / ${fmtQty(actualHours)}`],
                ["Sales order", soLine ? <Link key="so" href={`/orders/${soLine.o.id}`} className="text-brand hover:underline">{soLine.o.number} · {fmtUnitPrice(soLine.l.unitPrice)}/unit</Link> : "stock"],
                ["Outside POs", pos.length ? pos.map((p) => <Link key={p.id} href={`/purchasing/${p.id}`} className="mr-2 text-brand hover:underline">{p.number}</Link>) : "—"],
                ["Notes", wo.notes],
              ]}
            />
          </Card>
          {onFloor ? (
            <Card title="Complete">
              <ActionForm action={completeWorkOrderAction} className="space-y-2">
                <input type="hidden" name="workOrderId" value={wo.id} />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Good</span>
                    <Input name="qtyGood" type="number" step="0.0001" defaultValue={Math.max(0, remaining)} required />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Scrap</span>
                    <Input name="qtyScrap" type="number" step="0.0001" defaultValue={0} />
                  </div>
                </div>
                <Input name="scrapReason" placeholder="Scrap reason (if any)" />
                <Select name="locationId" defaultValue={stockLocs[0]?.id ?? ""}>
                  {stockLocs.map((l) => (
                    <option key={l.id} value={l.id}>
                      Into {l.code} · {l.name}
                    </option>
                  ))}
                </Select>
                <Input name="lotNumber" placeholder={`Lot (default ${wo.number})`} />
                {item.trackSerials ? (
                  <div className="space-y-1 rounded border border-line bg-paper p-2" data-serial-fields>
                    <span className="block text-xs text-ink-2">Serial numbers: each good unit gets one, counting up from</span>
                    <Input name="firstSerial" defaultValue={nextNumber ?? ""} aria-label="First serial number" />
                    <details>
                      <summary className="cursor-pointer text-xs text-ink-3">or type or scan every number</summary>
                      <Textarea name="serials" rows={3} placeholder="One per line, as many as the good quantity" aria-label="Serial numbers, one per line" />
                    </details>
                  </div>
                ) : null}
                <SubmitButton className="w-full">Complete work order</SubmitButton>
              </ActionForm>
            </Card>
          ) : null}
          {wo.status === "complete" ? (
            <Card title="Result">
              <DL
                rows={[
                  ["Completed", fmtDateTime(wo.completedAt)],
                  ["Good / scrap", `${fmtQty(wo.qtyComplete)} / ${fmtQty(wo.qtyScrap)}${wo.scrapReason ? ` (${wo.scrapReason})` : ""}`],
                  ["Actual unit cost", fmtMoney(Number(wo.qtyComplete) ? (cost - (cost / (Number(wo.qtyComplete) + Number(wo.qtyScrap))) * Number(wo.qtyScrap)) / Number(wo.qtyComplete) : 0)],
                  ["vs standard", fmtMoney(item.standardCost)],
                  ...(units.length ? ([["Serial numbers", <span key="sn" data-serials>{serialWords(units.map((u) => u.serial))}</span>]] as [string, React.ReactNode][]) : []),
                ]}
              />
              {units.length ? (
                <p className="mt-2 text-xs text-ink-3">
                  {units.filter((u) => u.shippedAt).length} of {units.length} shipped.{" "}
                  <Link href={`/lots?from=serials&q=${encodeURIComponent(item.sku)}`} className="text-brand hover:underline">
                    See the units
                  </Link>
                </p>
              ) : null}
            </Card>
          ) : null}
          {!["complete", "closed", "cancelled"].includes(wo.status) ? (
            <Card title="Planning">
              <ActionForm action={updateWorkOrderAction} className="space-y-2">
                <input type="hidden" name="workOrderId" value={wo.id} />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Priority (1 = first)</span>
                    <Input name="priority" type="number" min="1" max="9" defaultValue={wo.priority} />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Due</span>
                    <Input name="dueDate" type="date" defaultValue={wo.dueDate ?? ""} />
                  </div>
                  <div className="col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Hold until (leave empty to start when the schedule gets to it)</span>
                    <Input name="scheduledStart" type="date" defaultValue={wo.scheduledStart ?? ""} />
                  </div>
                  {wo.status === "planned" ? (
                    <div>
                      <span className="mb-1 block text-xs text-ink-2">Quantity</span>
                      <Input name="qty" type="number" step="0.0001" min="0.0001" defaultValue={wo.qty} />
                    </div>
                  ) : null}
                </div>
                <Textarea name="notes" placeholder="Notes for the floor (printed on the traveler)" defaultValue={wo.notes ?? ""} />
                <SubmitButton variant="secondary" className="w-full">
                  Save
                </SubmitButton>
              </ActionForm>
            </Card>
          ) : null}
          <AttachmentsCard entityType="work-order" entityId={wo.id} rows={docs} returnTo={`/work-orders/${wo.id}`} />
          {["planned", "released", "cancelled"].includes(wo.status) && Number(wo.materialCost) + Number(wo.laborCost) + Number(wo.outsideCost) === 0 && Number(wo.qtyComplete) === 0 ? (
            <DeleteCard action={deleteWorkOrderAction} id={wo.id} label={wo.number} />
          ) : null}
        </div>
      </div>
    </>
  );
}
