import Link from "@/components/ui/link";
import { Card, DL } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select } from "@/components/ui/fields";
import { receiveFromCustomerAction, returnToCustomerAction } from "@/modules/contract/actions";
import type { Held } from "@/modules/contract/supplied";
import { qtyWords } from "@/lib/units";

type Loc = { id: string; code: string; name: string; type: string };

/**
 * A part a customer supplies: whose it is, what is here against what open
 * jobs need, and the two things done with it that no purchase order covers:
 * taking it in from the customer and sending it back.
 */
export function SuppliedCard({ item, owner, held, locations, mayMove }: { item: { id: string; sku: string; uom: string; trackLots: boolean; defaultLocationId: string | null; ownerCustomerId: string }; owner: string; held: Held | null; locations: Loc[]; mayMove: boolean }) {
  const home = item.defaultLocationId ?? locations.find((l) => l.type === "customer")?.id ?? locations[0]?.id ?? "";
  const where = (name: string, label: string) => (
    <div className="w-32">
      <span className="mb-1 block text-xs text-ink-2">{label}</span>
      <Select name={name} defaultValue={home}>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.code}
          </option>
        ))}
      </Select>
    </div>
  );
  return (
    <Card title="The customer's part">
      <p className="mb-3 text-sm text-ink-2" data-supplied>
        This part belongs to{" "}
        <Link href={`/customers/${item.ownerCustomerId}`} className="text-brand hover:underline">
          {owner}
        </Link>
        . It is counted here and never bought: no cost, no price, and nothing on your books.
      </p>
      <DL
        rows={[
          ["On the shelf", qtyWords(held?.onHand ?? 0, item.uom)],
          [
            "Open jobs still need",
            held?.jobs.length ? (
              <span key="n">
                {qtyWords(held.needed, item.uom)}{" "}
                <span className="text-ink-3">
                  (
                  {held.jobs.map((j, i) => (
                    <span key={j.id}>
                      {i ? ", " : ""}
                      <Link href={`/work-orders/${j.id}`} className="text-brand hover:underline">
                        {j.number}
                      </Link>
                    </span>
                  ))}
                  )
                </span>
              </span>
            ) : (
              "none"
            ),
          ],
          ["Still to come from them", held && held.short > 0 ? <span key="s" className="font-medium text-warn">{qtyWords(held.short, item.uom)}</span> : "nothing"],
        ]}
      />
      {mayMove ? (
        <div className="mt-4 space-y-3 border-t border-line pt-3" data-supplied-moves>
          <ActionForm action={receiveFromCustomerAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="itemId" value={item.id} />
            <div className="w-24">
              <span className="mb-1 block text-xs text-ink-2">Received</span>
              <Input name="qty" type="number" step="0.0001" min="0" required aria-label={`${item.sku} received from ${owner}`} />
            </div>
            {where("locationId", "Put in")}
            {item.trackLots ? (
              <div className="w-32">
                <span className="mb-1 block text-xs text-ink-2">Their lot</span>
                <Input name="lotNumber" placeholder="on the label" />
              </div>
            ) : null}
            <div className="min-w-32 flex-1">
              <span className="mb-1 block text-xs text-ink-2">Their paperwork</span>
              <Input name="reference" placeholder="packing list number" />
            </div>
            <SubmitButton size="md">Receive from customer</SubmitButton>
          </ActionForm>
          <details>
            <summary className="cursor-pointer text-sm text-ink-2">Send some back</summary>
            <ActionForm action={returnToCustomerAction} className="mt-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="itemId" value={item.id} />
              <div className="w-24">
                <span className="mb-1 block text-xs text-ink-2">Going back</span>
                <Input name="qty" type="number" step="0.0001" min="0" required aria-label={`${item.sku} returned to ${owner}`} />
              </div>
              {where("locationId", "From")}
              {item.trackLots ? (
                <div className="w-32">
                  <span className="mb-1 block text-xs text-ink-2">Lot</span>
                  <Input name="lotNumber" placeholder="oldest first" />
                </div>
              ) : null}
              <div className="min-w-32 flex-1">
                <span className="mb-1 block text-xs text-ink-2">Note</span>
                <Input name="reference" placeholder="why, or their RMA" />
              </div>
              <SubmitButton size="md" variant="secondary">
                Return to customer
              </SubmitButton>
            </ActionForm>
          </details>
        </div>
      ) : null}
    </Card>
  );
}
