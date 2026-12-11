import type { quoteLines, quotes } from "@/lib/db/schema";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/fields";
import { Card } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { LineEditor, type PickItem, type PriceHint } from "@/components/forms/line-editor";
import { rowFromQuoteLine, type VendorPick, type WorkCenterPick } from "@/components/forms/estimate-draft";
import { createQuoteAction, updateQuoteAction } from "@/modules/sales/actions";
import { addDays, today } from "@/lib/money";
import type { CostModel } from "@/lib/costing";
import type { PartHistory } from "@/modules/sales/history";

export function QuoteForm({
  customers,
  items,
  quote,
  lines,
  defaults,
  defaultMarginPct,
  overheadPct,
  hintsByCustomer,
  standardTerms,
  costs,
  workCenters,
  vendors,
  histories,
}: {
  customers: { id: string; name: string }[];
  items: PickItem[];
  quote?: typeof quotes.$inferSelect;
  lines?: (typeof quoteLines.$inferSelect)[];
  defaults?: { customerId?: string; leadId?: string };
  defaultMarginPct: number;
  overheadPct: number;
  /** Every customer's price list, so the lines follow the customer picked. */
  hintsByCustomer?: Record<string, Record<string, PriceHint>>;
  standardTerms?: string | null;
  /** What each made part's cost is built from (src/modules/items/service.ts costModels). */
  costs?: Record<string, CostModel>;
  workCenters: WorkCenterPick[];
  vendors: VendorPick[];
  histories?: Record<string, PartHistory>;
}) {
  const initial = lines?.length ? lines.map(rowFromQuoteLine) : undefined;
  return (
    <ActionForm action={quote ? updateQuoteAction : createQuoteAction} className="space-y-4">
      {quote ? <input type="hidden" name="id" value={quote.id} /> : null}
      {defaults?.leadId ? <input type="hidden" name="leadId" value={defaults.leadId} /> : null}
      <Card>
        <FormGrid cols={4}>
          <Field label="Customer">
            <Select name="customerId" required defaultValue={quote?.customerId ?? defaults?.customerId ?? ""}>
              <option value="">Select customer</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Attention">
            <Input name="contactName" defaultValue={quote?.contactName ?? ""} placeholder="Buyer's name" />
          </Field>
          <Field label="Customer RFQ #">
            <Input name="customerRfq" defaultValue={quote?.customerRfq ?? ""} />
          </Field>
          <Field label="Quote discount %">
            <Input name="discountPct" type="number" step="0.01" min="0" max="100" defaultValue={quote?.discountPct ? String(quote.discountPct) : ""} />
          </Field>
          <Field label="Quote date">
            <Input name="quoteDate" type="date" defaultValue={quote?.quoteDate ?? today()} required />
          </Field>
          <Field label="Valid until">
            <Input name="validUntil" type="date" defaultValue={quote?.validUntil ?? addDays(today(), 30)} />
          </Field>
        </FormGrid>
      </Card>
      <Card title="Lines">
        <LineEditor items={items} mode="quote" initial={initial} defaultMarginPct={defaultMarginPct} overheadPct={overheadPct} hintsByCustomer={hintsByCustomer} costs={costs} workCenters={workCenters} vendors={vendors} histories={histories} />
        <p className="mt-2 text-xs text-ink-3">A part you have not made before: leave the item as New part, give its number and revision, and build the estimate from its material and steps. A line with no part number is a charge, such as tooling or a first article.</p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <Field label="Notes (printed on the quote)">
            <Textarea name="notes" defaultValue={quote?.notes ?? ""} />
          </Field>
        </Card>
        <Card>
          <Field label="Terms and conditions" hint="Printed under the lines">
            <Textarea name="terms" defaultValue={quote?.terms ?? standardTerms ?? ""} />
          </Field>
        </Card>
      </div>
      <div className="flex gap-2">
        <SubmitButton>{quote ? "Save changes" : "Create quote"}</SubmitButton>
        <LinkButton href={quote ? `/quotes/${quote.id}` : "/quotes"} variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </ActionForm>
  );
}
