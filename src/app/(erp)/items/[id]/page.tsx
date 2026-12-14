import Link from "@/components/ui/link";
import { MergeCard } from "@/components/forms/merge-card";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { attachments, bomLines, bomRevisions, customerParts, customers, items, orgs, routingOperations, vendors, workCenters, lots } from "@/lib/db/schema";
import { Badge, Card, DL, PageHeader } from "@/components/ui/page";
import { LinkButton, Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select, Textarea } from "@/components/ui/fields";
import { fmtMoney, fmtQty, round2, fmtCost } from "@/lib/money";
import { boughtWords, buyUnit, costPerBuy, qtyWords } from "@/lib/units";
import { activeBom, activeRouting, rollUpCost, whereUsed } from "@/modules/items/service";
import { onHand, stockByLocation } from "@/modules/inventory/service";
import { addBomLineAction, addOperationAction, newBomRevisionAction, recostItemAction, removeBomLineAction, removeOperationAction, setBackflushAction, setBomLineStepAction } from "@/modules/items/actions";
import { AutoSubmitCheckbox, AutoSubmitSelect } from "@/components/ui/auto-submit";
import { AttachmentsCard } from "@/components/forms/attachments";
import { vendorsForItem } from "@/modules/purchasing/service";
import { keepsStock, labelsFor, modesOf, typeLabel } from "@/lib/modes";
import { pickLocations } from "@/lib/pick";
import { heldForCustomers } from "@/modules/contract/supplied";
import { nextSerial, serialCounts } from "@/modules/contract/serials";
import { SuppliedCard } from "@/components/contract/supplied-card";
import { CustomerNumbers } from "@/components/contract/customer-numbers";

export default async function ItemPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ merged?: string }> }) {
  const { id } = await params;
  const { merged } = await searchParams;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [item] = await db.select().from(items).where(and(eq(items.id, id), eq(items.orgId, ctx.orgId)));
  if (!item) notFound();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const overheadPct = org?.settings.overheadPct ?? 0;
  const modes = modesOf(org?.settings);
  const words = labelsFor(modes);
  // Outside a factory a "make" item is a recipe: put together when it sells, never built ahead on a work order.
  const recipe = !modes.make;
  const bought = buyUnit(item);
  // A quantity kept in one unit and bought in another reads in both: 432 in (3 bars).
  const kept = (n: number | string) => {
    const v = Number(n);
    if (!bought.converts) return fmtQty(v);
    return v > 0 && Number.isInteger(v / bought.factor) ? `${qtyWords(v, item.uom)} (${qtyWords(v / bought.factor, bought.uom)})` : qtyWords(v, item.uom);
  };
  const lotIds = new Map((await db.select({ id: lots.id, lotNumber: lots.lotNumber }).from(lots).where(and(eq(lots.orgId, ctx.orgId), eq(lots.itemId, item.id)))).map((l) => [l.lotNumber, l.id]));
  const shelved = keepsStock(modes) && item.type !== "service" && !(recipe && item.type === "make");

  const bom = await activeBom(db, ctx.orgId, item.id);
  const lines = bom
    ? await db
        .select({ line: bomLines, sku: items.sku, name: items.name, type: items.type, uom: items.uom, standardCost: items.standardCost, componentId: items.id, owner: items.ownerCustomerId })
        .from(bomLines)
        .innerJoin(items, eq(items.id, bomLines.componentItemId))
        .where(eq(bomLines.bomRevisionId, bom.id))
        .orderBy(asc(bomLines.position))
    : [];
  const routing = await activeRouting(db, ctx.orgId, item.id);
  const ops = routing
    ? await db
        .select({ op: routingOperations, wc: workCenters.name, rate: workCenters.hourlyRate, vendorName: vendors.name })
        .from(routingOperations)
        .leftJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
        .leftJoin(vendors, eq(vendors.id, routingOperations.outsideVendorId))
        .where(eq(routingOperations.routingId, routing.id))
        .orderBy(asc(routingOperations.seq))
    : [];
  // Parts can be tied to routing steps once a made item has a routing (backflush issues them at that step).
  const steps = !recipe && item.type === "make" && ops.length > 0;
  const lastSeq = ops.length ? ops[ops.length - 1].op.seq : null;
  const partsAt = (seq: number) => {
    const here = lines.filter((l) => (l.line.opSeq ?? lastSeq) === seq).length;
    return here === 1 ? "1 part" : `${here} parts`;
  };
  const [wcs, vendorList, used, stock, total, docs, revs, suppliers] = await Promise.all([
    db.select().from(workCenters).where(and(eq(workCenters.orgId, ctx.orgId), eq(workCenters.active, true))).orderBy(asc(workCenters.code)),
    db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.orgId, ctx.orgId)).orderBy(asc(vendors.name)),
    whereUsed(db, ctx.orgId, item.id),
    stockByLocation(db, ctx.orgId, item.id),
    onHand(db, ctx.orgId, item.id),
    db.select().from(attachments).where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "item"), eq(attachments.entityId, item.id))).orderBy(asc(attachments.createdAt)),
    db.select().from(bomRevisions).where(and(eq(bomRevisions.orgId, ctx.orgId), eq(bomRevisions.itemId, item.id))).orderBy(asc(bomRevisions.createdAt)),
    vendorsForItem(db, ctx.orgId, item.id),
  ]);
  // Contract work: whose the part is, what customers call it, and the serial numbers of what was made.
  const supplied = !!item.ownerCustomerId;
  const [customerList, theirNumbers, held, stockLocs, numbered] = modes.make
    ? await Promise.all([
        db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, ctx.orgId)).orderBy(asc(customers.name)),
        db.select({ id: customerParts.id, customerId: customerParts.customerId, customer: customers.name, partNumber: customerParts.partNumber }).from(customerParts).innerJoin(customers, eq(customers.id, customerParts.customerId)).where(and(eq(customerParts.orgId, ctx.orgId), eq(customerParts.itemId, item.id))).orderBy(asc(customers.name)),
        supplied ? heldForCustomers(db, ctx.orgId, item.ownerCustomerId as string).then((rows) => rows.find((h) => h.itemId === item.id) ?? null) : Promise.resolve(null),
        supplied ? pickLocations(db, ctx.orgId).then((l) => l.filter((x) => x.type !== "wip")) : Promise.resolve([]),
        item.trackSerials ? Promise.all([serialCounts(db, ctx.orgId, item.id), nextSerial(db, ctx.orgId, item.id)]).then(([c, next]) => ({ ...c, next })) : Promise.resolve(null),
      ])
    : [[], [], null, [], null];
  const owner = supplied ? (customerList.find((c) => c.id === item.ownerCustomerId)?.name ?? "a customer") : null;
  // In a recipe, ingredients are picked from a list rather than typed as part numbers.
  const ingredients = recipe && item.type === "make" ? await db.select({ sku: items.sku, name: items.name, uom: items.uom }).from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.type, "buy"), eq(items.status, "active"))).orderBy(asc(items.name)) : [];
  let cost = { material: 0, labor: 0, outside: 0, overhead: 0, total: 0 };
  try {
    cost = await rollUpCost(db, ctx.orgId, item.id, { overheadPct });
  } catch {
    /* loop or missing */
  }

  // What one costs: its recipe if it has one, otherwise what was paid.
  const unitCost = item.type === "make" ? cost.total : Number(item.avgCost) || Number(item.standardCost);

  return (
    <>
      <PageHeader
        title={
          recipe ? (
            <span>
              {item.name} <span className="font-normal text-ink-2">· {item.sku}</span>
            </span>
          ) : (
            <span>
              {item.sku} <span className="font-normal text-ink-2">· {item.name}</span>
            </span>
          )
        }
        description={
          <span className="flex items-center gap-2">
            <Badge tone={item.type === "make" ? "info" : "neutral"}>{typeLabel(item.type, modes)}</Badge>
            {owner ? <Badge tone="info">supplied by {owner}</Badge> : null}
            {item.trackSerials ? <Badge>serial numbers</Badge> : null}
            {recipe ? item.category ? <span>{item.category}</span> : null : <span>Rev {item.revision}</span>}
            {!recipe && item.drawingNumber ? <span>· Drawing {item.drawingNumber}</span> : null}
            {item.status === "obsolete" ? <Badge tone="bad">obsolete</Badge> : null}
          </span>
        }
        crumbs={[{ href: "/items", label: words.items }]}
        actions={
          <>
            {item.type === "make" && modes.make ? (
              <LinkButton href={`/work-orders/new?itemId=${item.id}`} variant="secondary">
                New work order
              </LinkButton>
            ) : item.type === "buy" && !supplied ? (
              <LinkButton href={`/purchasing/new?itemId=${item.id}`} variant="secondary">
                New PO
              </LinkButton>
            ) : null}
            {item.type !== "service" ? (
              <LinkButton href={`/print/labels?id=${item.id}`} variant="secondary">
                Labels
              </LinkButton>
            ) : null}
            <LinkButton href={`/items/${item.id}/edit`}>Edit</LinkButton>
          </>
        }
      />
      {merged ? <div className="mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">{merged} was merged into this {words.item}.</div> : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {item.type === "make" || item.type === "phantom" ? (
            <Card
              title={recipe ? "Recipe: what one uses" : `Bill of materials ${bom ? `· rev ${bom.rev}` : ""}`}
              actions={
                recipe ? null : (
                  <span className="flex items-center gap-1">
                    <LinkButton href={`/items/${item.id}/bom`} variant="ghost" size="sm">
                      Revisions and import
                    </LinkButton>
                    <form action={newBomRevisionAction}>
                      <input type="hidden" name="itemId" value={item.id} />
                      <Button variant="ghost" size="sm" type="submit">
                        New revision
                      </Button>
                    </form>
                  </span>
                )
              }
              padded={false}
            >
              <table className="data">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{words.component}</th>
                    <th>{recipe ? "Unit" : "Type"}</th>
                    <th className="num">Qty per</th>
                    <th className="num">{recipe ? "Waste %" : "Scrap %"}</th>
                    <th className="num">Unit cost</th>
                    <th className="num">Extended</th>
                    {steps ? <th title="The routing step that uses this part; a backflush step issues it automatically">Used at</th> : null}
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={l.line.id}>
                      <td className="text-ink-3">{i + 1}</td>
                      <td>
                        <Link href={`/items/${l.componentId}`} className="font-medium text-brand hover:underline">
                          {recipe ? l.name : l.sku}
                        </Link>{" "}
                        <span className="text-ink-3">{recipe ? "" : l.name}</span>
                        {l.line.refDes ? <div className="text-xs text-ink-3">{l.line.refDes}</div> : null}
                        {l.line.notes ? <div className="text-xs text-ink-3">{l.line.notes}</div> : null}
                      </td>
                      <td>{recipe ? <span className="text-ink-2">{l.uom}</span> : l.owner ? <Badge tone="info">customer&apos;s</Badge> : <Badge tone={l.type === "make" ? "info" : "neutral"}>{l.type}</Badge>}</td>
                      <td className="num">{fmtQty(l.line.qty)}</td>
                      <td className="num">{Number(l.line.scrapPct).toFixed(1)}</td>
                      <td className="num">{l.owner ? <span className="text-ink-3">theirs</span> : fmtCost(l.standardCost)}</td>
                      <td className="num">{l.owner ? <span className="text-ink-3">—</span> : fmtMoney(Number(l.standardCost) * Number(l.line.qty) * (1 + Number(l.line.scrapPct) / 100))}</td>
                      {steps ? (
                        <td>
                          <form action={setBomLineStepAction}>
                            <input type="hidden" name="id" value={l.line.id} />
                            <input type="hidden" name="itemId" value={item.id} />
                            <AutoSubmitSelect name="opSeq" label={`Step that uses ${l.sku}`} defaultValue={l.line.opSeq == null ? "" : String(l.line.opSeq)}>
                              <option value="">last step</option>
                              {ops.map((o) => (
                                <option key={o.op.id} value={o.op.seq}>
                                  {o.op.seq} {o.op.name}
                                </option>
                              ))}
                            </AutoSubmitSelect>
                          </form>
                        </td>
                      ) : null}
                      <td className="text-right">
                        <form action={removeBomLineAction}>
                          <input type="hidden" name="id" value={l.line.id} />
                          <input type="hidden" name="itemId" value={item.id} />
                          <button className="text-xs text-ink-3 hover:text-bad" type="submit">
                            remove
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                  {!lines.length ? (
                    <tr>
                      <td colSpan={steps ? 9 : 8} className="text-ink-3">
                        {recipe ? "Nothing in the recipe yet. Add what one of these uses: selling it will take that much off the shelf." : "No components yet. Add the first one below."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <div className="border-t border-line p-3">
                <ActionForm action={addBomLineAction} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="itemId" value={item.id} />
                  {recipe ? (
                    <div className="w-64">
                      <span className="mb-1 block text-xs text-ink-2">Ingredient</span>
                      <Select name="componentSku" required defaultValue="">
                        <option value="" disabled>
                          Pick one
                        </option>
                        {ingredients.map((g) => (
                          <option key={g.sku} value={g.sku}>
                            {g.name} ({g.uom})
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : (
                    <div className="w-44">
                      <span className="mb-1 block text-xs text-ink-2">Component SKU</span>
                      <Input name="componentSku" required placeholder="PLATE-001" />
                    </div>
                  )}
                  <div className="w-24">
                    <span className="mb-1 block text-xs text-ink-2">{recipe ? "How much" : "Qty per"}</span>
                    <Input name="qty" type="number" step="0.0001" defaultValue={1} required />
                  </div>
                  <div className="w-24">
                    <span className="mb-1 block text-xs text-ink-2">{recipe ? "Waste %" : "Scrap %"}</span>
                    <Input name="scrapPct" type="number" step="0.1" defaultValue={0} />
                  </div>
                  {recipe ? null : (
                    <div className="w-32">
                      <span className="mb-1 block text-xs text-ink-2">Ref / position</span>
                      <Input name="refDes" placeholder="R1, left bracket…" />
                    </div>
                  )}
                  {steps ? (
                    <div className="w-40">
                      <span className="mb-1 block text-xs text-ink-2">Used at step</span>
                      <Select name="opSeq" defaultValue="">
                        <option value="">last step</option>
                        {ops.map((o) => (
                          <option key={o.op.id} value={o.op.seq}>
                            {o.op.seq} {o.op.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                  <div className="flex-1">
                    <span className="mb-1 block text-xs text-ink-2">Note</span>
                    <Input name="notes" />
                  </div>
                  <SubmitButton size="md" variant="secondary">
                    {recipe ? "Add to recipe" : "Add component"}
                  </SubmitButton>
                </ActionForm>
              </div>
            </Card>
          ) : null}

          {item.type === "make" && modes.make ? (
            <Card title={`Routing ${routing ? `· rev ${routing.rev}` : ""}`} padded={false}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Operation</th>
                    <th>Work center</th>
                    <th className="num">Setup h</th>
                    <th className="num">Run min/unit</th>
                    <th className="num">Outside $/unit</th>
                    <th title="Issue the parts used at this step automatically when it reports finished quantities">Backflush</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {ops.map((o) => (
                    <tr key={o.op.id}>
                      <td className="text-ink-3">{o.op.seq}</td>
                      <td>
                        <div className="font-medium">{o.op.name}</div>
                        {o.op.instructions ? <div className="text-xs text-ink-3">{o.op.instructions}</div> : null}
                      </td>
                      <td>{o.vendorName ? `Outside: ${o.vendorName}` : o.wc ?? "—"}</td>
                      <td className="num">{fmtQty(o.op.setupHours)}</td>
                      <td className="num">{fmtQty(round2(Number(o.op.runHoursPerUnit) * 60))}</td>
                      <td className="num">{fmtMoney(o.op.outsideCostPerUnit)}</td>
                      <td>
                        <form action={setBackflushAction}>
                          <input type="hidden" name="id" value={o.op.id} />
                          <input type="hidden" name="itemId" value={item.id} />
                          <AutoSubmitCheckbox name="backflush" defaultChecked={o.op.backflush} label={o.op.backflush ? `uses ${partsAt(o.op.seq)}` : "off"} />
                        </form>
                      </td>
                      <td className="text-right">
                        <form action={removeOperationAction}>
                          <input type="hidden" name="id" value={o.op.id} />
                          <input type="hidden" name="itemId" value={item.id} />
                          <button className="text-xs text-ink-3 hover:text-bad" type="submit">
                            remove
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                  {!ops.length ? (
                    <tr>
                      <td colSpan={8} className="text-ink-3">
                        No operations yet. Add the steps to make this item.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <div className="border-t border-line p-3">
                <ActionForm action={addOperationAction} className="grid grid-cols-2 gap-2 md:grid-cols-6">
                  <input type="hidden" name="itemId" value={item.id} />
                  <div className="md:col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Operation</span>
                    <Input name="name" required placeholder="Cut, deburr, assemble…" />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Work center</span>
                    <Select name="workCenterId" defaultValue="">
                      <option value="">—</option>
                      {wcs.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Setup hours</span>
                    <Input name="setupHours" type="number" step="0.01" defaultValue={0} />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Run min / unit</span>
                    <Input name="runMinutesPerUnit" type="number" step="0.1" defaultValue={0} />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Outside vendor</span>
                    <Select name="outsideVendorId" defaultValue="">
                      <option value="">—</option>
                      {vendorList.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Outside $ / unit</span>
                    <Input name="outsideCostPerUnit" type="number" step="0.01" defaultValue={0} />
                  </div>
                  <div className="md:col-span-3">
                    <span className="mb-1 block text-xs text-ink-2">Instructions (printed on the traveler)</span>
                    <Textarea name="instructions" className="min-h-9" rows={1} />
                  </div>
                  <label className="flex items-center gap-2 self-end pb-2 text-xs" title="Issue the parts used at this step automatically when it reports finished quantities">
                    <input type="checkbox" name="backflush" /> Backflush
                  </label>
                  <div className="self-end">
                    <SubmitButton size="md" variant="secondary">
                      Add operation
                    </SubmitButton>
                  </div>
                </ActionForm>
              </div>
            </Card>
          ) : null}

          <Card title="Where used" padded={false}>
            <table className="data">
              <tbody>
                {used.map((u) => (
                  <tr key={`${u.parentId}-${u.rev}`}>
                    <td>
                      <Link href={`/items/${u.parentId}`} className="font-medium text-brand hover:underline">
                        {u.parentSku}
                      </Link>{" "}
                      <span className="text-ink-3">{u.parentName}</span>
                    </td>
                    <td>rev {u.rev}</td>
                    <td className="num whitespace-nowrap">
                      {fmtQty(u.qty)} {bought.converts ? `${item.uom} ` : ""}per
                    </td>
                  </tr>
                ))}
                {!used.length ? (
                  <tr>
                    <td className="text-ink-3">{recipe ? "Not used in any recipe." : "Not used in any BOM."}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
        </div>

        <div className="space-y-4">
          {supplied && owner ? (
            <SuppliedCard item={{ id: item.id, sku: item.sku, uom: item.uom, trackLots: item.trackLots, defaultLocationId: item.defaultLocationId, ownerCustomerId: item.ownerCustomerId as string }} owner={owner} held={held} locations={stockLocs} mayMove={can(ctx.role, "inventory.edit")} />
          ) : null}
          {supplied ? null : (
          <Card
            title="Cost"
            actions={
              <form action={recostItemAction}>
                <input type="hidden" name="itemId" value={item.id} />
                <button className="text-xs text-brand hover:underline" type="submit">
                  Recalculate
                </button>
              </form>
            }
          >
            {recipe ? (
              <DL
                rows={[
                  ...(item.type === "make"
                    ? ([["Recipe cost", <strong key="t">{fmtCost(cost.total)}</strong>]] as [string, React.ReactNode][])
                    : ([
                        ["Cost", <strong key="t">{fmtCost(unitCost)}</strong>],
                        ["Average paid (stock)", fmtCost(item.avgCost)],
                        ["Last paid", fmtCost(item.lastCost)],
                      ] as [string, React.ReactNode][])),
                  ["Price", Number(item.salesPrice) > 0 ? fmtMoney(item.salesPrice) : "not sold on its own"],
                  ["Margin at price", Number(item.salesPrice) > 0 ? `${fmtMoney(Number(item.salesPrice) - unitCost)} · ${(((Number(item.salesPrice) - unitCost) / Number(item.salesPrice)) * 100).toFixed(0)}%` : "—"],
                ]}
              />
            ) : (
              <DL
                rows={[
                  ["Material", fmtMoney(cost.material)],
                  ["Labour", fmtMoney(cost.labor)],
                  ...(item.type === "make" ? ([["Batch size", `${fmtQty(item.batchSize)} a run, the setup spread over them`]] as [string, React.ReactNode][]) : []),
                  ["Outside", fmtMoney(cost.outside)],
                  [`Overhead (${overheadPct}% of labour)`, fmtMoney(cost.overhead)],
                  ["Rolled-up cost", <strong key="t">{fmtMoney(cost.total)}</strong>],
                  ["Stored standard", fmtCost(item.standardCost)],
                  ["Average cost (stock)", fmtCost(item.avgCost)],
                  ["Last purchase cost", bought.converts ? `${fmtCost(item.lastCost)} / ${item.uom} · ${fmtCost(costPerBuy(Number(item.lastCost), bought.factor))} / ${bought.uom}` : fmtCost(item.lastCost)],
                  ["Sales price", fmtMoney(item.salesPrice)],
                  ["Margin at price", item.salesPrice ? `${(((Number(item.salesPrice) - cost.total) / Number(item.salesPrice)) * 100).toFixed(1)}%` : "—"],
                ]}
              />
            )}
          </Card>
          )}
          {numbered ? (
            <Card title="Serial numbers">
              <p className="text-sm text-ink-2" data-serials>
                Each finished unit is numbered when its job is completed. {numbered.all ? `${numbered.all} numbered so far, ${numbered.here} still here.` : "None numbered yet."} The next is <span className="font-mono text-xs text-ink">{numbered.next}</span>.
              </p>
              {numbered.all ? (
                <div className="mt-2">
                  <LinkButton href={`/lots?from=serials&q=${encodeURIComponent(item.sku)}`} variant="ghost" size="sm">
                    See the units
                  </LinkButton>
                </div>
              ) : null}
            </Card>
          ) : null}
          {recipe && item.type === "make" ? (
            <Card title="Made when it sells">
              <p className="text-sm text-ink-2">Nothing is kept on the shelf. Each one shipped takes its recipe out of stock and posts that as the cost of the sale.</p>
            </Card>
          ) : null}
          {shelved ? (
          <Card title={`Stock · ${fmtQty(total)} ${item.uom}`}>
            {stock.length ? (
              <table className="data">
                <tbody>
                  {stock.map((s) => (
                    <tr key={`${s.locationId}-${s.lotNumber}`}>
                      <td>{s.code}</td>
                      <td className="text-ink-3">
                        {s.lotNumber && lotIds.get(s.lotNumber) ? (
                          <Link href={`/lots/${lotIds.get(s.lotNumber)}`} className="text-brand hover:underline">
                            {s.lotNumber}
                          </Link>
                        ) : (
                          (s.lotNumber ?? "")
                        )}
                      </td>
                      <td className="num">{fmtQty(s.onHand)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-ink-3">Nothing on hand.</p>
            )}
            <div className="mt-3 flex gap-2">
              <LinkButton href={`/inventory/adjust?itemId=${item.id}`} variant="secondary" size="sm">
                Adjust / count
              </LinkButton>
              <LinkButton href={`/inventory?itemId=${item.id}`} variant="ghost" size="sm">
                History
              </LinkButton>
            </div>
          </Card>
          ) : null}
          {shelved ? (
          <Card title={recipe ? "Reordering" : "Planning"}>
            <DL
              rows={[
                ...(supplied
                  ? []
                  : ([
                      ["Reorder point", kept(item.reorderPoint)],
                      ["Reorder qty", kept(item.reorderQty)],
                      ["Safety stock", kept(item.safetyStock)],
                      ["Min order qty", kept(item.minOrderQty)],
                    ] as [string, React.ReactNode][])),
                ...(bought.converts ? ([["Bought", <span key="b" data-bought>{boughtWords(item)}</span>]] as [string, React.ReactNode][]) : []),
                ["Lead time", `${item.leadTimeDays} days`],
                ["Lots", item.trackLots ? "tracked" : "not tracked"],
                ["Shelf life", item.shelfLifeDays ? `${item.shelfLifeDays} days` : "—"],
                ["Weight", Number(item.weight) ? `${fmtQty(item.weight)} lb` : "—"],
                ["Category", item.category],
                ["Barcode", item.barcode],
                ...(recipe ? [] : ([["BOM revisions", revs.map((r) => `${r.rev} (${r.status})`).join(", ") || "—"]] as [string, React.ReactNode][])),
              ]}
            />
          </Card>
          ) : null}
          {item.type === "buy" && !supplied ? (
            <Card title="Vendors" padded={false}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Vendor</th>
                    <th>Their p/n</th>
                    <th className="num">Last cost</th>
                    <th className="num">Lead d</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((s) => (
                    <tr key={s.vi.id}>
                      <td>
                        <Link href={`/vendors/${s.vendorId}`} className="text-brand hover:underline">
                          {s.vendorName}
                        </Link>
                        {s.vi.preferred ? <span className="ml-1 text-xs text-ink-3">preferred</span> : null}
                      </td>
                      <td>{s.vi.vendorPartNo}</td>
                      <td className="num whitespace-nowrap">
                        {fmtCost(s.vi.lastCost)}
                        {bought.converts ? <span className="text-xs text-ink-3"> / {bought.uom}</span> : null}
                      </td>
                      <td className="num">{s.vi.leadTimeDays ?? s.vendorLead}</td>
                    </tr>
                  ))}
                  {!suppliers.length ? (
                    <tr>
                      <td colSpan={4} className="text-ink-3">
                        No vendor prices yet. Add them on the vendor&apos;s page or receive a PO.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <div className="p-3">
                <LinkButton href={`/purchasing/new?itemId=${item.id}${item.preferredVendorId ? `&vendorId=${item.preferredVendorId}` : ""}`} variant="secondary" size="sm">
                  Raise PO
                </LinkButton>
              </div>
            </Card>
          ) : null}
          {modes.make && item.type !== "service" ? <CustomerNumbers itemId={item.id} rows={theirNumbers} customers={customerList} mayEdit={can(ctx.role, "master.edit")} /> : null}
          <AttachmentsCard entityType="item" entityId={item.id} rows={docs} plain={recipe} />
          {ctx.role === "owner" || ctx.role === "office" ? <MergeCard db={db} orgId={ctx.orgId} kind="item" record={{ id: item.id, code: item.sku, name: item.name }} /> : null}
        </div>
      </div>
    </>
  );
}
