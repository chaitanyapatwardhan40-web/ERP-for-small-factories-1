import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Textarea } from "@/components/ui/fields";
import { AddressFields } from "@/components/forms/address-fields";
import { OrderLines } from "@/components/webshop/order-lines";
import { orderPageFor, orderPageOrg } from "@/modules/webshop/service";
import { fenced } from "@/lib/db/fence";
import { accessFor } from "@/modules/billing/access";
import { placeWebOrderAction } from "@/modules/webshop/actions";

/**
 * A company's order page, linked from its website: pick quantities, say who
 * and where, send. It arrives in Kitwise as a draft order with the customer
 * matched by email or made; the office confirms it.
 */
export default async function OrderPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<{ placed?: string }> }) {
  const { key } = await params;
  const sp = await searchParams;
  const db = await getDb();
  const org = await orderPageOrg(db, key);
  if (!org || (await accessFor(db, org.id, org.settings)).state === "locked") notFound();
  // The rest is read under the database fence: only this company's products can show.
  const page = await fenced(db, org.id, (tx) => orderPageFor(tx, key));
  if (!page) notFound();
  const company = page.org.settings.company?.legalName || page.org.name;
  return (
    <div className="mx-auto max-w-3xl px-5 py-8">
      <h1 className="text-2xl font-semibold">{company}</h1>
      {page.org.settings.orderPage?.intro ? <p className="mt-2 whitespace-pre-line text-sm text-ink-2">{page.org.settings.orderPage.intro}</p> : null}
      {sp.placed ? (
        <div role="status" className="mt-6 rounded border border-good/30 bg-good-soft px-4 py-3 text-good">
          <div className="font-medium">Thank you: we have your order {sp.placed}.</div>
          <div className="text-sm">We will confirm it by email. You can place another below.</div>
        </div>
      ) : null}
      {page.products.length ? (
        <ActionForm action={placeWebOrderAction} className="mt-6 space-y-5">
          <input type="hidden" name="key" value={key} />
          <input type="hidden" name="nonce" value={randomUUID()} />
          <div aria-hidden className="absolute left-[-9999px]">
            <label>
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <OrderLines products={page.products} currency={page.org.settings.currency ?? "USD"} />
          <div className="grid gap-3 rounded border border-line bg-white p-4 md:grid-cols-2">
            <Field label="Your name">
              <Input name="name" autoComplete="name" />
            </Field>
            <Field label="Company">
              <Input name="company" autoComplete="organization" />
            </Field>
            <Field label="Email (we confirm the order here)">
              <Input name="email" type="email" required autoComplete="email" />
            </Field>
            <Field label="Phone">
              <Input name="phone" type="tel" autoComplete="tel" />
            </Field>
            <Field label="Your PO number (optional)">
              <Input name="customerPo" />
            </Field>
            <Field label="Needed by (optional)">
              <Input name="neededBy" type="date" />
            </Field>
            <div className="md:col-span-2">
              <AddressFields prefix="ship" title="Ship to" />
            </div>
            <Field label="Anything we should know" className="md:col-span-2">
              <Textarea name="notes" rows={2} />
            </Field>
          </div>
          <SubmitButton>Send the order</SubmitButton>
          <p className="text-xs text-ink-3">Prices are before shipping and tax. Nothing is charged now: we confirm the order and invoice it when it ships.</p>
        </ActionForm>
      ) : (
        <p className="mt-6 text-sm text-ink-2">Nothing is on offer here yet.</p>
      )}
      <p className="mt-10 text-xs text-ink-3">Orders go straight to {company} through Kitwise.</p>
    </div>
  );
}
