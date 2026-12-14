import type { customers, items, vendors } from "@/lib/db/schema";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/fields";
import { LinkButton } from "@/components/ui/button";
import { saveItemAction } from "@/modules/items/actions";
import { DEFAULT_MODES, keepsStock, type Modes } from "@/lib/modes";

export function ItemForm({
  item,
  vendorList,
  customerList = [],
  units,
  modes = DEFAULT_MODES,
}: {
  item?: typeof items.$inferSelect;
  vendorList: Pick<typeof vendors.$inferSelect, "id" | "name">[];
  customerList?: Pick<typeof customers.$inferSelect, "id" | "name">[];
  units: string[];
  modes?: Modes;
}) {
  const factory = modes.make;
  const stocked = keepsStock(modes);
  // A unit already on the item stays selectable even if it is not in the company's list.
  const unitList = item?.uom && !units.includes(item.uom) ? [item.uom, ...units] : units;
  return (
    <ActionForm action={saveItemAction} className="space-y-4">
      {item ? <input type="hidden" name="id" value={item.id} /> : null}
      <FormGrid cols={3}>
        <Field label={factory ? "SKU / part number" : "Code"} hint={factory ? undefined : "Short and unique: what you would write on a shelf label"}>
          <Input name="sku" required defaultValue={item?.sku ?? ""} />
        </Field>
        <Field label="Name" className="md:col-span-2">
          <Input name="name" required defaultValue={item?.name ?? ""} />
        </Field>
        {factory ? (
          <Field label="Type" hint="Make: built here. Buy: purchased. Phantom: a grouping that explodes into its parts. Service: labour or outside work.">
            <Select name="type" defaultValue={item?.type ?? "buy"}>
              <option value="make">Make</option>
              <option value="buy">Buy</option>
              <option value="phantom">Phantom</option>
              <option value="service">Service</option>
            </Select>
          </Field>
        ) : (
          <Field label="Kind" hint={stocked ? "Bought in: kept on the shelf. Made here: put together from a recipe when it sells. Service: labour, a fee, a call-out." : "Service: labour, a fee, a call-out. Bought in: a part or product you resell."}>
            <Select name="type" defaultValue={item?.type ?? (stocked ? "buy" : "service")}>
              <option value="buy">Bought in</option>
              {stocked ? <option value="make">Made here, from a recipe</option> : null}
              <option value="service">Service</option>
              {item?.type === "phantom" ? <option value="phantom">Bundle</option> : null}
              {!stocked && item?.type === "make" ? <option value="make">Made here, from a recipe</option> : null}
            </Select>
          </Field>
        )}
        <Field label="Unit of measure" hint={stocked ? "The unit it is kept, used and costed in." : undefined}>
          <Select name="uom" defaultValue={item?.uom ?? "ea"}>
            {unitList.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </Select>
        </Field>
        {stocked ? (
          <>
            <Field label="Bought by (if another unit)" hint="Bar stock bought by the bar and used by the inch: unit in, bought by bar.">
              <Input name="purchaseUom" list="purchase-units" placeholder="bar, sheet, spool, box" defaultValue={item?.purchaseUom ?? ""} />
              <datalist id="purchase-units">
                {["bar", "sheet", "spool", "roll", "coil", "box", "case", "bag", "pack", "pallet"].map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </Field>
            <Field label="One of those holds" hint="In the unit of measure: 144 for a 12 ft bar kept by the inch. POs are written in the unit it is bought by; receiving turns it into this one.">
              <Input name="purchaseFactor" type="number" step="0.0001" min="0" defaultValue={item?.purchaseUom ? item.purchaseFactor : ""} />
            </Field>
          </>
        ) : null}
        <Field label="Status">
          <Select name="status" defaultValue={item?.status ?? "active"}>
            <option value="active">Active</option>
            <option value="obsolete">Obsolete</option>
          </Select>
        </Field>
        <Field label={factory ? "Standard cost" : "Cost"} hint={factory ? "Buy items: purchase cost. Make items: rolled up from BOM and routing." : "What one costs you. For something made from a recipe, add the recipe and press Recalculate."}>
          <Input name="standardCost" type="number" step="0.0001" defaultValue={item?.standardCost ?? 0} />
        </Field>
        <Field label="Sales price">
          <Input name="salesPrice" type="number" step="0.01" defaultValue={item?.salesPrice ?? 0} />
        </Field>
        <Field label="Lead time (days)">
          <Input name="leadTimeDays" type="number" defaultValue={item?.leadTimeDays ?? 0} />
        </Field>
        <Field label="Reorder point">
          <Input name="reorderPoint" type="number" step="0.0001" defaultValue={item?.reorderPoint ?? 0} />
        </Field>
        <Field label="Reorder quantity">
          <Input name="reorderQty" type="number" step="0.0001" defaultValue={item?.reorderQty ?? 0} />
        </Field>
        <Field label="Preferred vendor">
          <Select name="preferredVendorId" defaultValue={item?.preferredVendorId ?? ""}>
            <option value="">—</option>
            {vendorList.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        </Field>
        {factory ? (
          <>
            <Field label="Revision">
              <Input name="revision" defaultValue={item?.revision ?? "A"} />
            </Field>
            <Field label="Drawing number">
              <Input name="drawingNumber" defaultValue={item?.drawingNumber ?? ""} />
            </Field>
            <Field label="Batch size" hint="Made parts: how many you usually run at once. The setup is spread over them in the standard cost.">
              <Input name="batchSize" type="number" step="0.0001" min="1" defaultValue={item?.batchSize ?? 1} />
            </Field>
          </>
        ) : (
          <>
            <input type="hidden" name="revision" value={item?.revision ?? "A"} />
            <input type="hidden" name="drawingNumber" value={item?.drawingNumber ?? ""} />
            <input type="hidden" name="batchSize" value={item?.batchSize ?? 1} />
          </>
        )}
        <Field label="Category">
          <Input name="category" defaultValue={item?.category ?? ""} placeholder={factory ? "Hardware, raw stock, kits…" : stocked ? "Disposables, glassware, cleaning…" : "Services, parts…"} />
        </Field>
        <Field label="Barcode / UPC">
          <Input name="barcode" defaultValue={item?.barcode ?? ""} />
        </Field>
        <Field label="Weight (lb)">
          <Input name="weight" type="number" step="0.0001" min="0" defaultValue={item?.weight ?? 0} />
        </Field>
        <Field label="Safety stock" hint="Floor below which the shortage list suggests buying">
          <Input name="safetyStock" type="number" step="0.0001" min="0" defaultValue={item?.safetyStock ?? 0} />
        </Field>
        <Field label="Minimum order qty">
          <Input name="minOrderQty" type="number" step="0.0001" min="0" defaultValue={item?.minOrderQty ?? 0} />
        </Field>
        <Field label="Shelf life (days)" hint="Blank = none">
          <Input name="shelfLifeDays" type="number" min="0" defaultValue={item?.shelfLifeDays ?? ""} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" name="trackLots" defaultChecked={item?.trackLots ?? false} /> Track lots
        </label>
        {factory ? (
          <>
            <Field label="Supplied by a customer" hint="Their own part, sent in for their builds. It is counted here but never bought, and it stays off your books: no cost, no price, no reorder.">
              <Select name="ownerCustomerId" defaultValue={item?.ownerCustomerId ?? ""}>
                <option value="">No, we buy or make it</option>
                {customerList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm" title="Made parts: each finished unit is numbered when the job is completed, and the numbers print on the certificate.">
              <input type="checkbox" name="trackSerials" defaultChecked={item?.trackSerials ?? false} /> Serial number on each finished unit
            </label>
          </>
        ) : null}
      </FormGrid>
      <Field label="Description">
        <Textarea name="description" defaultValue={item?.description ?? ""} />
      </Field>
      <div className="flex gap-2">
        <SubmitButton>{item ? "Save changes" : factory ? "Create item" : "Create product"}</SubmitButton>
        <LinkButton href={item ? `/items/${item.id}` : "/items"} variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </ActionForm>
  );
}
