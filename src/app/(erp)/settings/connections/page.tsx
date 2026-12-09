import Link from "@/components/ui/link";
import { and, asc, desc, eq, gt, inArray, or } from "drizzle-orm";
import { requireOrg, can } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { inboundEvents, items, orgs, salesOrders, shopLinks } from "@/lib/db/schema";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select, Textarea } from "@/components/ui/fields";
import { fmtDateTime, fmtMoney } from "@/lib/money";
import { getIntegration, mayConnect } from "@/modules/integrations/service";
import { connectEasypostAction, disconnectEasypostAction, saveLabelDefaultsAction } from "@/modules/labels/actions";
import { labelMode } from "@/modules/labels/service";
import { SHOPIFY_SCOPES, type ShopifyConfig } from "@/modules/webshop/shopify";
import { connectShopifyAction, disconnectShopifyAction, saveOrderPageAction, syncShopifyAction } from "@/modules/webshop/actions";
import { savePortalSettingsAction } from "@/modules/portal/actions";
import { emailConfigured } from "@/modules/messages/provider";
import { connectStripeAction, disconnectStripeAction } from "@/modules/payments/actions";

export const metadata = { title: "Connections" };

/**
 * The few outside systems a business cannot do without: a label service for
 * UPS, FedEx and USPS, a way for orders to come in from the web (its own
 * order page, or Shopify), and the customer portal.
 */
export default async function ConnectionsPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const owner = can(ctx.role, "settings.edit");
  const blocked = await mayConnect(db, ctx.orgId);
  const easypost = await getIntegration<{ keyEnd?: string; webhookId?: string | null; webhookNote?: string | null }>(db, ctx.orgId, "easypost");
  const mode = await labelMode(db, ctx.orgId);
  const shopify = await getIntegration<ShopifyConfig>(db, ctx.orgId, "shopify");
  const stripe = await getIntegration<{ keyEnd?: string; webhookId?: string | null; webhookNote?: string | null; live?: boolean }>(db, ctx.orgId, "stripe");
  const linked = shopify ? await db.select({ id: shopLinks.id, itemId: shopLinks.itemId, lastQty: shopLinks.lastQty }).from(shopLinks).where(eq(shopLinks.orgId, ctx.orgId)) : [];
  const shopOrders = await db
    .select({ id: salesOrders.id, number: salesOrders.number, customerPo: salesOrders.customerPo, status: salesOrders.status, subtotal: salesOrders.subtotal, at: salesOrders.createdAt })
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, ctx.orgId), eq(salesOrders.source, "shopify")))
    .orderBy(desc(salesOrders.createdAt))
    .limit(5);
  const failures = await db
    .select()
    .from(inboundEvents)
    .where(and(eq(inboundEvents.orgId, ctx.orgId), inArray(inboundEvents.status, ["failed"])))
    .orderBy(desc(inboundEvents.createdAt))
    .limit(3);
  const page = org.settings.orderPage ?? {};
  const sellable = await db
    .select({ id: items.id, sku: items.sku, name: items.name, price: items.salesPrice, soldOnline: items.soldOnline })
    .from(items)
    .where(and(eq(items.orgId, ctx.orgId), eq(items.status, "active"), or(gt(items.salesPrice, 0), eq(items.soldOnline, true))))
    .orderBy(asc(items.sku));
  const pageUrl = page.key ? `${appUrl()}/order/${page.key}` : null;
  const box = org.settings.labels?.box ?? { length: 12, width: 10, height: 8 };
  return (
    <>
      <PageHeader title="Connections" description="Shipping labels, card payments on invoices, orders from the web, and the customer portal." />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Shipping labels (EasyPost)">
            {easypost ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone={easypost.status === "connected" ? "good" : "bad"}>{easypost.status === "connected" ? "connected" : "problem"}</Badge>
                  <span className="text-ink-2">Key ending {easypost.config.keyEnd ?? "…"}</span>
                </div>
                <p className="text-ink-2">Buy UPS, FedEx and USPS labels on any shipment. The tracking number goes on the shipment and to the customer; the label&apos;s cost posts to Shipping and Postage.</p>
                <p className="text-xs text-ink-3">{easypost.config.webhookId ? "Tracking updates come back on their own." : (easypost.config.webhookNote ?? "Tracking updates are off.")}</p>
                {easypost.lastError ? <p className="text-xs text-bad">{easypost.lastError}</p> : null}
                {owner ? (
                  <form action={disconnectEasypostAction}>
                    <Button type="submit" variant="secondary" size="sm">
                      Disconnect
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : blocked ? (
              <p className="text-sm text-ink-2">
                {blocked} {mode === "sample" ? "Shipments here buy sample labels: made up, marked SAMPLE, not valid for shipping." : ""}
              </p>
            ) : owner ? (
              <ActionForm action={connectEasypostAction} className="space-y-3">
                <p className="text-sm text-ink-2">
                  Make a free account at easypost.com and copy an API key from Account, API Keys. A test key buys free test labels to try it; the production key buys real ones, charged to your EasyPost account. No carrier accounts of
                  your own are needed.
                </p>
                <Field label="EasyPost API key">
                  <Input name="apiKey" type="password" autoComplete="off" required />
                </Field>
                <SubmitButton>Connect</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-ink-3">Not connected. The owner connects it here.</p>
            )}
            {owner ? (
              <ActionForm action={saveLabelDefaultsAction} className="mt-4 space-y-2 border-t border-line pt-3">
                <div className="text-xs font-medium text-ink-2">The box most shipments go in, inches</div>
                <div className="grid grid-cols-3 gap-2">
                  <Input name="length" type="number" step="0.5" min="0" defaultValue={box.length} aria-label="Length" />
                  <Input name="width" type="number" step="0.5" min="0" defaultValue={box.width} aria-label="Width" />
                  <Input name="height" type="number" step="0.5" min="0" defaultValue={box.height} aria-label="Height" />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="chargeCustomer" defaultChecked={org.settings.labels?.chargeCustomer ?? false} /> Add each label&apos;s cost to the customer&apos;s freight unless I untick it
                </label>
                <SubmitButton variant="secondary" size="sm">
                  Save
                </SubmitButton>
              </ActionForm>
            ) : null}
          </Card>

          <Card title="Card payments on invoices (Stripe)">
            <div id="stripe" />
            {stripe ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone={stripe.status === "connected" ? "good" : "bad"}>{stripe.status === "connected" ? "connected" : "problem"}</Badge>
                  <span className="text-ink-2">
                    {stripe.config.live ? "Live" : "Test"} key ending {stripe.config.keyEnd ?? "…"}
                  </span>
                </div>
                <p className="text-ink-2">Open invoices can take a pay link for card or bank payment. The money goes to your Stripe account; the payment records itself on the invoice and in the books.</p>
                <p className="text-xs text-ink-3">{stripe.config.webhookId ? "Payments come back on their own." : (stripe.config.webhookNote ?? "Payments do not record themselves.")}</p>
                {stripe.lastError ? <p className="text-xs text-bad">{stripe.lastError}</p> : null}
                {owner ? (
                  <form action={disconnectStripeAction}>
                    <Button type="submit" variant="secondary" size="sm">
                      Disconnect (switches off open pay links)
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : blocked ? (
              <p className="text-sm text-ink-2">{blocked}</p>
            ) : owner ? (
              <ActionForm action={connectStripeAction} className="space-y-3">
                <p className="text-sm text-ink-2">
                  Customers pay an invoice by card or bank from a link on it, into your own Stripe account. In Stripe, open Developers, API keys and copy the secret key (a test key to try it). Kitwise adds the webhook that records the
                  payments.
                </p>
                <Field label="Stripe secret key">
                  <Input name="apiKey" type="password" autoComplete="off" placeholder="sk_live_…" required />
                </Field>
                <SubmitButton>Connect</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-ink-3">Not connected. The owner connects it here.</p>
            )}
          </Card>

          <Card title="Customer portal">
            <div id="portal" />
            <p className="text-sm text-ink-2">
              Customers see their orders, shipments with tracking, invoices with the pay link, their statement and quotes, and send you a PO, at{" "}
              <span className="font-mono text-xs">{appUrl()}/portal</span>. They sign in with a link sent to an email on the customer or one of its contacts.
            </p>
            {!emailConfigured() ? <p className="mt-2 text-xs text-warn">Email is not set up, so sign-in links cannot go out on their own: make one from a customer&apos;s page and send it yourself.</p> : null}
            {owner ? (
              <ActionForm action={savePortalSettingsAction} className="mt-3 flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="enabled" defaultChecked={!!org.settings.portal?.enabled} /> Customers can sign in
                </label>
                <SubmitButton variant="secondary" size="sm">
                  Save
                </SubmitButton>
              </ActionForm>
            ) : (
              <p className="mt-2 text-sm">{org.settings.portal?.enabled ? "On." : "Off."}</p>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Your order page">
            <p className="text-sm text-ink-2">A page your customers order from, linked from your website. Orders arrive as drafts for you to confirm, with the customer matched by email or added.</p>
            {page.enabled && pageUrl ? (
              <p className="mt-2 text-sm">
                <a href={pageUrl} target="_blank" rel="noreferrer" className="break-all font-mono text-xs text-brand hover:underline">
                  {pageUrl}
                </a>
              </p>
            ) : null}
            {owner ? (
              <ActionForm action={saveOrderPageAction} className="mt-3 space-y-3">
                <input type="hidden" name="products" value="1" />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="enabled" defaultChecked={!!page.enabled} /> Take orders on the page
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="showStock" defaultChecked={!!page.showStock} /> Show how many are available
                </label>
                <Field label="A few words at the top (optional)">
                  <Textarea name="intro" rows={2} defaultValue={page.intro ?? ""} />
                </Field>
                <div>
                  <div className="mb-1 text-xs font-medium text-ink-2">Products on the page (those with a price)</div>
                  <div className="max-h-56 space-y-0.5 overflow-auto rounded border border-line p-2">
                    {sellable.map((i) => (
                      <label key={i.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="product" value={i.id} defaultChecked={i.soldOnline} />
                        <span className="font-mono text-xs">{i.sku}</span> {i.name}
                        <span className="ml-auto text-xs text-ink-3">{Number(i.price) ? fmtMoney(i.price) : "no price"}</span>
                      </label>
                    ))}
                  </div>
                </div>
                {page.key ? (
                  <label className="flex items-center gap-2 text-xs text-ink-3">
                    <input type="checkbox" name="newKey" /> Give the page a new address (the old link stops working)
                  </label>
                ) : null}
                <SubmitButton variant="secondary">Save</SubmitButton>
              </ActionForm>
            ) : null}
          </Card>

          <Card title="Shopify">
            {shopify ? (
              <div className="space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={shopify.status === "connected" ? "good" : "bad"}>{shopify.status === "connected" ? "connected" : "problem"}</Badge>
                  <span>{shopify.config.shopName ?? shopify.config.shop}</span>
                  <span className="font-mono text-xs text-ink-3">{shopify.config.shop}</span>
                </div>
                <p className="text-ink-2">
                  New orders arrive as drafts. {linked.length === 1 ? "1 product is" : `${linked.length} products are`} matched by SKU; {linked.length === 1 ? "its" : "their"} stock goes back to Shopify after each change and every morning.
                </p>
                <p className="text-xs text-ink-3">{shopify.config.webhookId ? "Orders come in on their own." : (shopify.config.webhookNote ?? "")}</p>
                {shopify.config.lastSyncAt ? (
                  <p className="text-xs text-ink-3">
                    Stock last sent {fmtDateTime(shopify.config.lastSyncAt)}
                    {shopify.config.lastSyncNote ? `: ${shopify.config.lastSyncNote}` : "."}
                  </p>
                ) : null}
                {shopify.lastError ? <p className="text-xs text-bad">{shopify.lastError}</p> : null}
                {failures.map((f) => (
                  <p key={f.id} className="text-xs text-bad">
                    {fmtDateTime(f.createdAt)}: an order could not be taken in ({f.note}).
                  </p>
                ))}
                {shopOrders.length ? (
                  <ul className="space-y-0.5 text-xs">
                    {shopOrders.map((o) => (
                      <li key={o.id}>
                        <Link href={`/orders/${o.id}`} className="text-brand hover:underline">
                          {o.number}
                        </Link>{" "}
                        {o.customerPo} · {o.status} · {fmtMoney(o.subtotal)}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {owner ? (
                  <>
                    <ActionForm action={syncShopifyAction} className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
                      <Field label="Shopify location our stock is">
                        <Select name="locationId" defaultValue={shopify.config.locationId} className="h-8 py-0">
                          {(shopify.config.locations ?? []).map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <label className="flex items-center gap-1 text-xs">
                        <input type="checkbox" name="rematch" /> match products again
                      </label>
                      <SubmitButton variant="secondary" size="sm">
                        Send stock now
                      </SubmitButton>
                    </ActionForm>
                    <form action={disconnectShopifyAction}>
                      <Button type="submit" variant="secondary" size="sm">
                        Disconnect
                      </Button>
                    </form>
                  </>
                ) : null}
              </div>
            ) : blocked ? (
              <p className="text-sm text-ink-2">{blocked}</p>
            ) : owner ? (
              <ActionForm action={connectShopifyAction} className="space-y-3">
                <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-2">
                  <li>In Shopify&apos;s Dev Dashboard (dev.shopify.com), signed in as the store&apos;s owner, create an app named Kitwise.</li>
                  <li>
                    Give its version these access scopes and release it: <span className="font-mono text-xs">{SHOPIFY_SCOPES.join(", ")}</span>.
                  </li>
                  <li>Install the app on your store, then copy its Client ID and Client secret here.</li>
                </ol>
                <Field label="Store address">
                  <Input name="shop" placeholder="yourstore.myshopify.com" required />
                </Field>
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="Client ID">
                    <Input name="clientId" autoComplete="off" />
                  </Field>
                  <Field label="Client secret">
                    <Input name="clientSecret" type="password" autoComplete="off" required />
                  </Field>
                </div>
                <details className="text-xs text-ink-3">
                  <summary className="cursor-pointer">An app made in the Shopify admin before 2026?</summary>
                  <div className="mt-2">
                    <Field label="Its Admin API access token (starts shpat_)" hint="Then the client secret is the app's API secret key.">
                      <Input name="accessToken" type="password" autoComplete="off" />
                    </Field>
                  </div>
                </details>
                <SubmitButton>Connect the store</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-ink-3">Not connected. The owner connects it here.</p>
            )}
          </Card>
          <p className="px-1 text-xs text-ink-3">
            Something else to connect? The{" "}
            <Link href="/settings/api" className="text-brand hover:underline">
              API and webhooks
            </Link>{" "}
            let any system read and place orders.
          </p>
        </div>
      </div>
    </>
  );
}
