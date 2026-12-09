import Link from "@/components/ui/link";
import { PRICING } from "@/lib/pricing";
import { desc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { auditLog, memberships, orgs, users, ROLES } from "@/lib/db/schema";
import { Card, PageHeader, Badge } from "@/components/ui/page";
import { Button, buttonClass } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/fields";
import { AddressFields } from "@/components/forms/address-fields";
import { changePasswordAction, changeRoleAction, createPracticeAction, deletePracticeAction, inviteMemberAction, removeMemberAction, resetPracticeAction, updateModesAction, updateSettingsAction } from "@/modules/platform/actions";
import { practiceFor, practiceOf } from "@/modules/platform/clone";
import { saveEmailSettingsAction, sendDigestNowAction } from "@/modules/messages/actions";
import { emailConfigured } from "@/modules/messages/provider";
import { payLinksOn } from "@/modules/payments/stripe";
import { businessTypeOf, modesOf } from "@/lib/modes";
import { fmtDateTime } from "@/lib/money";
import { FrontLineCard } from "@/components/settings/front-line-card";
import { allows, EDITION_INFO } from "@/lib/editions";
import { requireTwoFactorAction, signMemberOutAction } from "@/modules/platform/account-actions";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const cardOn = await payLinksOn(db, ctx.orgId);
  const [[org], members, recent] = await Promise.all([
    db.select().from(orgs).where(eq(orgs.id, ctx.orgId)),
    db.select({ m: memberships, name: users.name, email: users.email, twoFactor: users.totpEnabledAt }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, ctx.orgId)),
    db.select({ a: auditLog, who: users.name }).from(auditLog).leftJoin(users, eq(users.id, auditLog.userId)).where(eq(auditLog.orgId, ctx.orgId)).orderBy(desc(auditLog.createdAt)).limit(40),
  ]);
  const s = org.settings;
  const modes = modesOf(s);
  const [practice, source] = await Promise.all([s.practiceOf ? Promise.resolve(null) : practiceFor(db, ctx.orgId), s.practiceOf ? practiceOf(db, ctx.orgId) : Promise.resolve(null)]);
  return (
    <>
      <PageHeader title="Settings" description={org.name} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Shop">
            <ActionForm action={updateSettingsAction} className="space-y-3">
              <FormGrid cols={3}>
                <Field label="Shop name" className="md:col-span-3">
                  <Input name="name" defaultValue={org.name} required />
                </Field>
                <Field label="Currency">
                  <Input name="currency" defaultValue={s.currency ?? "USD"} maxLength={3} />
                </Field>
                <Field label="Default terms (days)">
                  <Input name="defaultTermsDays" type="number" defaultValue={s.defaultTermsDays ?? 30} />
                </Field>
                <Field label="Default sales tax %">
                  <Input name="defaultTaxRatePct" type="number" step="0.01" defaultValue={s.defaultTaxRatePct ?? 0} />
                </Field>
                <Field label="Overhead % of labour" hint="Applied to work orders at completion and in cost roll-ups">
                  <Input name="overheadPct" type="number" step="0.1" defaultValue={s.overheadPct ?? 0} />
                </Field>
                <Field label="Default quote margin %">
                  <Input name="defaultMarginPct" type="number" step="0.1" defaultValue={s.defaultMarginPct ?? 30} />
                </Field>
                <Field label="Over-receipt allowed %" hint="How far a receipt may exceed the PO quantity">
                  <Input name="overReceiptPct" type="number" step="0.1" min="0" defaultValue={s.overReceiptPct ?? 0} />
                </Field>
              </FormGrid>
              <fieldset className="space-y-3 rounded border border-line p-3">
                <legend className="px-1 text-xs font-medium text-ink-2">Company (printed on quotes, POs, invoices)</legend>
                <FormGrid cols={3}>
                  <Field label="Legal name" className="md:col-span-3">
                    <Input name="legalName" defaultValue={s.company?.legalName ?? ""} placeholder={org.name} />
                  </Field>
                  <Field label="Phone">
                    <Input name="phone" defaultValue={s.company?.phone ?? ""} />
                  </Field>
                  <Field label="Email">
                    <Input name="email" type="email" defaultValue={s.company?.email ?? ""} />
                  </Field>
                  <Field label="Website">
                    <Input name="website" defaultValue={s.company?.website ?? ""} />
                  </Field>
                  <Field label="Tax ID / EIN">
                    <Input name="taxId" defaultValue={s.company?.taxId ?? ""} />
                  </Field>
                </FormGrid>
                <AddressFields prefix="co" value={s.company?.address} title="Address (default ship-to on purchase orders)" />
              </fieldset>
              <fieldset className="space-y-3 rounded border border-line p-3">
                <legend className="px-1 text-xs font-medium text-ink-2">Standard text on documents</legend>
                <FormGrid cols={2}>
                  <Field label="Quote terms">
                    <Textarea name="quoteTerms" defaultValue={s.documents?.quoteTerms ?? ""} placeholder="Prices valid 30 days. Lead time from receipt of order…" />
                  </Field>
                  <Field label="Purchase order terms">
                    <Textarea name="poTerms" defaultValue={s.documents?.poTerms ?? ""} placeholder="Certs of conformance required with each shipment…" />
                  </Field>
                  <Field label="Invoice terms">
                    <Textarea name="invoiceTerms" defaultValue={s.documents?.invoiceTerms ?? ""} placeholder="1.5% per month on balances past due…" />
                  </Field>
                  <Field label="Invoice footer">
                    <Textarea name="invoiceFooter" defaultValue={s.documents?.invoiceFooter ?? ""} placeholder="Remit to…" />
                  </Field>
                </FormGrid>
              </fieldset>
              <SubmitButton>Save settings</SubmitButton>
            </ActionForm>
          </Card>
          {ctx.role === "owner" ? <FrontLineCard orgId={ctx.orgId} /> : null}
          <Card title="Audit log" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Record</th>
                </tr>
              </thead>
              <tbody>
                {recent.map(({ a, who }) => (
                  <tr key={a.id}>
                    <td className="text-xs">{fmtDateTime(a.createdAt)}</td>
                    <td>{who ?? "system"}</td>
                    <td className="font-mono text-xs">{a.action}</td>
                    <td className="text-xs text-ink-3">{a.entityType}</td>
                  </tr>
                ))}
                {!recent.length ? (
                  <tr>
                    <td colSpan={4} className="text-ink-3">
                      Nothing yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
        </div>
        <div className="space-y-4">
          <div id="people" />
          <Card title="People with access">
            <ul className="mb-3 space-y-1.5 text-sm">
              {members.map(({ m, name, email, twoFactor }) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span>
                    <span className="font-medium">{name}</span> <span className="text-xs text-ink-3">{email}</span>
                    <span className="ml-1 text-[11px] text-ink-3">{twoFactor ? "· two-factor on" : "· two-factor off"}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {m.userId !== ctx.userId ? (
                      <form action={changeRoleAction} className="flex items-center gap-1">
                        <input type="hidden" name="id" value={m.id} />
                        <select name="role" defaultValue={m.role} className="rounded border border-line bg-white px-1 py-0.5 text-xs">
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <button type="submit" className="text-xs text-brand hover:underline">
                          set
                        </button>
                      </form>
                    ) : (
                      <Badge tone="info">{m.role}</Badge>
                    )}
                    {m.userId !== ctx.userId && ctx.role === "owner" ? (
                      <ActionForm action={signMemberOutAction}>
                        <input type="hidden" name="userId" value={m.userId} />
                        <button type="submit" className="text-xs text-ink-2 hover:underline" title="Signs them out on every browser and phone">
                          sign out
                        </button>
                      </ActionForm>
                    ) : null}
                    {m.userId !== ctx.userId ? (
                      <form action={removeMemberAction}>
                        <input type="hidden" name="id" value={m.id} />
                        <Button type="submit" size="sm" variant="ghost">
                          remove
                        </Button>
                      </form>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <ActionForm action={inviteMemberAction} className="space-y-2">
              <Input name="name" placeholder="Name" required />
              <Input name="email" type="email" placeholder="Email" required />
              <div className="grid grid-cols-2 gap-2">
                <Select name="role" defaultValue="office">
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </Select>
                <Input name="password" type="text" placeholder="Temporary password (10+ characters)" required minLength={10} />
              </div>
              <SubmitButton variant="secondary" className="w-full">
                Add person
              </SubmitButton>
            </ActionForm>
            <p className="mt-2 text-xs text-ink-3">Creates the account if the email is new; they change the password after signing in. Owner: all. Office: sell, buy, make. Shop: floor and stock. Accountant: books. Read-only.</p>
          </Card>
          <div id="modes">
            <Card title="What you use">
              <ActionForm action={updateModesAction} className="space-y-3">
                <p className="text-sm text-ink-2">
                  The menu, Today and the assistant follow what is switched on. Turning something off hides its screens; nothing is deleted.{" "}
                  <Link href="/for" className="text-brand hover:underline">
                    How each kind of business uses it
                  </Link>
                </p>
                <div className="space-y-2">
                  {(
                    [
                      ["make", "We make or assemble things", "Items with BOMs and routings, work orders, shop floor, schedule, quality, machines"],
                      ["stock", "We keep stock and ship it", "Inventory, what to buy, sales orders, shipments"],
                      ["serve", "We do projects or services", "Projects, time and expenses, progress billing"],
                      ["retail", "We sell over the counter", "Daily sales from the till, recipes that use up stock"],
                      ["sellOnline", "We sell online", "Sales orders and shipping; the order page and Shopify are under Connections"],
                    ] as const
                  ).map(([key, label, hint]) =>
                    allows(s.edition, key) ? (
                      <label key={key} className="flex items-start gap-2 text-sm">
                        <input type="checkbox" name={key} defaultChecked={modes[key]} className="mt-1 accent-brand" />
                        <span>
                          <span className="block font-medium">{label}</span>
                          <span className="block text-xs text-ink-3">{hint}</span>
                        </span>
                      </label>
                    ) : (
                      <div key={key} className="flex items-start gap-2 text-sm text-ink-3">
                        <input type="checkbox" disabled className="mt-1" aria-label={label} />
                        <span>
                          <span className="block font-medium">{label}</span>
                          <span className="block text-xs">
                            Not in {EDITION_INFO[s.edition ?? "everything"].label}.{" "}
                            <Link href="/settings/billing" className="text-brand hover:underline">
                              Change version
                            </Link>
                          </span>
                        </span>
                      </div>
                    ),
                  )}
                </div>
                <input type="hidden" name="businessType" value={businessTypeOf(s)} />
                <SubmitButton variant="secondary" className="w-full">
                  Save
                </SubmitButton>
              </ActionForm>
            </Card>
          </div>
          <Card title="Email and the weekly digest">
            <p className="text-sm text-ink-2">
              Quotes, acknowledgements, purchase orders, invoices and statements go out from their pages; each one shows delivered, opened or bounced.{" "}
              {emailConfigured() ? <span className="text-good">Email is set up.</span> : <span className="text-warn">Email is not set up: add RESEND_API_KEY (and RESEND_WEBHOOK_SECRET for delivery status). Messages are kept until then.</span>}
            </p>
            <ActionForm action={saveEmailSettingsAction} className="mt-3 space-y-2">
              <Input name="fromName" defaultValue={s.email?.fromName ?? ""} placeholder={`From name (${org.name})`} />
              <Input name="fromEmail" type="email" defaultValue={s.email?.fromEmail ?? ""} placeholder="From address (a domain verified with the provider)" />
              <Input name="replyTo" type="email" defaultValue={s.email?.replyTo ?? ""} placeholder="Reply-to (optional)" />
              <Input name="digestTo" type="email" defaultValue={s.digest?.to ?? ""} placeholder="Monday digest to (blank = off)" />
              <SubmitButton variant="secondary" className="w-full">
                Save
              </SubmitButton>
            </ActionForm>
            <ActionForm action={sendDigestNowAction} className="mt-2">
              <input type="hidden" name="to" value={s.digest?.to ?? ""} />
              <SubmitButton variant="ghost" size="sm" className="w-full">
                Send this week&apos;s digest now
              </SubmitButton>
            </ActionForm>
            <p className="mt-2 text-xs text-ink-3">The digest: what is late, cash and receivables, what shipped or was billed, what was quoted, the trends, and the views pinned to Today. Views can also be emailed daily or on Mondays from their list.</p>
          </Card>
          <Card title="Card payments">
            {cardOn ? (
              <p className="text-sm text-ink-2">
                <span className="text-good">Your Stripe account is connected.</span> Add a pay link on any open invoice; it prints and emails with the invoice, the money goes to your account, and the payment records itself when the customer pays.
              </p>
            ) : (
              <p className="text-sm text-ink-2">
                Let customers pay an invoice by card or bank from a link on it, into your own Stripe account. Connect it in{" "}
                <Link href="/settings/connections#stripe" className="text-brand hover:underline">
                  Connections
                </Link>
                .
              </p>
            )}
          </Card>
          <Card title="Practice workspace">
            {source ? (
              <>
                <p className="text-sm text-ink-2">This is the practice copy of {source.name}. Reset it to start from a fresh copy of the real company.</p>
                {ctx.role === "owner" ? (
                  <form action={resetPracticeAction} className="mt-3">
                    <input type="hidden" name="id" value={ctx.orgId} />
                    <Button type="submit" variant="secondary" className="w-full">
                      Reset to a fresh copy
                    </Button>
                  </form>
                ) : null}
              </>
            ) : practice ? (
              <>
                <p className="text-sm text-ink-2">
                  <span className="font-medium">{practice.name}</span> is a copy of this company for training people and trying things. Everyone with access here has the same access there. Switch to it at the top of the page.
                </p>
                <p className="mt-1 text-xs text-ink-3">Last reset {fmtDateTime(practice.updatedAt)}.</p>
                {ctx.role === "owner" ? (
                  <div className="mt-3 flex gap-2">
                    <form action={resetPracticeAction} className="flex-1">
                      <input type="hidden" name="id" value={practice.id} />
                      <Button type="submit" variant="secondary" className="w-full">
                        Reset to a fresh copy
                      </Button>
                    </form>
                    <form action={deletePracticeAction}>
                      <input type="hidden" name="id" value={practice.id} />
                      <Button type="submit" variant="ghost">
                        Remove
                      </Button>
                    </form>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <p className="text-sm text-ink-2">A copy of this company, with everything in it, for training people and trying changes. Nothing done there touches the real company, and you can reset it to a fresh copy any time.</p>
                {ctx.role === "owner" ? (
                  <form action={createPracticeAction} className="mt-3">
                    <Button type="submit" variant="secondary" className="w-full">
                      Make a practice copy
                    </Button>
                  </form>
                ) : (
                  <p className="mt-3 text-xs text-ink-3">An owner can make one from here.</p>
                )}
              </>
            )}
          </Card>
          <Card title="Your data">
            <p className="text-sm text-ink-2">Everything this company holds, as one zip: a CSV and a JSON file per table, plus the people with access. Credentials are never included. Every download is logged.</p>
            <ul className="mt-2 space-y-1 text-xs text-ink-3">
              {PRICING.dataPromise.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {ctx.role === "owner" ? (
              <a href="/api/export/all" className={buttonClass("secondary", "md", "mt-3 w-full")} download>
                Export everything
              </a>
            ) : (
              <p className="mt-3 text-xs text-ink-3">An owner can export everything from here.</p>
            )}
          </Card>
          <Card title="Sign-in">
            <div className="mb-3 space-y-2 text-sm">
              <p>
                <Link href="/account/security" className="text-brand hover:underline">
                  Your sign-in
                </Link>
                : two-factor sign-in with an authenticator app ({ctx.session.user.twoFactor ? "on" : "off"}), and every browser you are signed in on.
              </p>
              {ctx.role === "owner" ? (
                <ActionForm action={requireTwoFactorAction} className="space-y-2">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" name="required" defaultChecked={!!s.security?.requireTwoFactor} className="mt-1 accent-brand" />
                    <span>Everyone in {org.name} signs in with a code from an authenticator app</span>
                  </label>
                  <SubmitButton variant="secondary" size="sm">
                    Save
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </Card>
          <Card title="Your password">
            <ActionForm action={changePasswordAction} className="space-y-2">
              <Input name="current" type="password" placeholder="Current password" autoComplete="current-password" required />
              <Input name="next" type="password" placeholder="New password (10+ characters)" autoComplete="new-password" required minLength={10} />
              <Input name="confirm" type="password" placeholder="Repeat new password" autoComplete="new-password" required />
              <SubmitButton variant="secondary" className="w-full">
                Change password
              </SubmitButton>
            </ActionForm>
          </Card>
        </div>
      </div>
    </>
  );
}
