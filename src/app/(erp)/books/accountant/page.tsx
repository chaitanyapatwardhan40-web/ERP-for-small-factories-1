import Link from "@/components/ui/link";
import { and, asc, eq } from "drizzle-orm";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { accounts, memberships, orgs, users } from "@/lib/db/schema";
import { Card, PageHeader, Tabs } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select } from "@/components/ui/fields";
import { buttonClass } from "@/components/ui/button";
import { addDays, fmtMoney, today } from "@/lib/money";
import { monthRange } from "@/modules/books/extras";
import { ACCOUNTANT_FORMATS, accountantExport, defaultXeroTaxRate, type AccountantFormat } from "@/modules/books/accountant";
import { saveAccountantMapAction } from "@/modules/books/accountant-actions";
import { BOOKS_TABS } from "../tabs";

export const metadata = { title: "For your accountant" };

/**
 * Everything an outside accountant needs without a seat anywhere else: the
 * month's journal in QuickBooks Online or Xero's import shape, our accounts
 * named as theirs, and a login that sees everything and changes only the books.
 */
export default async function AccountantPage({ searchParams }: { searchParams: Promise<{ month?: string; format?: string; detail?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const settings = org?.settings.accountantExport ?? {};
  const format = (["qbo", "xero", "csv"].includes(sp.format ?? "") ? sp.format : (settings.format ?? "qbo")) as AccountantFormat;
  const lastMonth = addDays(`${today().slice(0, 7)}-01`, -1).slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : lastMonth;
  const range = monthRange(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
  const detail = sp.detail === "1";
  const preview = await accountantExport(db, ctx.orgId, { ...range, format, detail });
  const chart = await db.select().from(accounts).where(and(eq(accounts.orgId, ctx.orgId), eq(accounts.active, true))).orderBy(asc(accounts.code));
  const accountants = await db
    .select({ name: users.name, email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.role, "accountant")));
  const months = Array.from({ length: 13 }, (_, i) => {
    const d = new Date(`${today().slice(0, 7)}-15T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    return d.toISOString().slice(0, 7);
  });
  const mayMap = can(ctx.role, "books.edit");
  const theirs = format === "xero" ? "Xero account code" : "QuickBooks account name";
  return (
    <>
      <PageHeader title="For your accountant" description="The month's journal ready to import into QuickBooks Online or Xero, and a login that changes nothing outside the books." />
      <Tabs tabs={BOOKS_TABS} current="/books/accountant" />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Download the journal">
            <form className="grid gap-3 md:grid-cols-4" action="/books/accountant">
              <Field label="Month">
                <Select name="month" defaultValue={month}>
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {new Date(`${m}-15T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Their software">
                <Select name="format" defaultValue={format}>
                  {ACCOUNTANT_FORMATS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Lines">
                <Select name="detail" defaultValue={detail ? "1" : "0"}>
                  <option value="0">One per month</option>
                  <option value="1">Every entry</option>
                </Select>
              </Field>
              <div className="flex items-end">
                <button type="submit" className={buttonClass("secondary", "md", "w-full")}>
                  Show
                </button>
              </div>
            </form>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-paper px-3 py-2 text-sm">
              <span>
                {range.from} to {range.to}: {preview.journals} {preview.journals === 1 ? "journal" : "journals"}, {preview.lines} lines, {fmtMoney(preview.debits)} on each side.
              </span>
              <a href={`/api/books/accountant?from=${range.from}&to=${range.to}&format=${format}${detail ? "&detail=1" : ""}`} className={buttonClass("primary", "md")} download>
                Download {preview.lines ? "" : "(empty) "}CSV
              </a>
            </div>
            {preview.unmapped.length ? (
              <p className="mt-2 text-xs text-warn">
                {preview.unmapped.length} {preview.unmapped.length === 1 ? "account goes" : "accounts go"} out under our own {format === "xero" ? "code" : "name"} until named below: {preview.unmapped.map((u) => `${u.code} ${u.account}`).join(", ")}.
              </p>
            ) : null}
            <div className="mt-3 space-y-1 text-xs text-ink-3">
              {format === "qbo" ? (
                <>
                  <p>QuickBooks Online: Settings, Import data, Journal entries, then choose the file. Turn account numbers off in QuickBooks while importing.</p>
                  <p>Receivable and payable lines carry the customer or vendor name; QuickBooks needs that name to exist on its side, or name those accounts as a clearing account below.</p>
                </>
              ) : format === "xero" ? (
                <p>
                  Xero: Accounting, Advanced, Manual journals, Import. Lines carry account codes and the tax rate &ldquo;{settings.xeroTaxRate || defaultXeroTaxRate(org?.settings.currency)}&rdquo;; dates are{" "}
                  {org?.settings.currency && !["USD", "CAD"].includes(org.settings.currency) ? "day first" : "month first"}, as Xero reads them for your region.
                </p>
              ) : (
                <p>Every line with our account code and name, for any other software.</p>
              )}
            </div>
          </Card>
          {format !== "csv" ? (
            <Card title={`Our accounts, named as in ${format === "xero" ? "Xero" : "QuickBooks"}`}>
              {mayMap ? (
                <ActionForm action={saveAccountantMapAction} className="space-y-3">
                  <input type="hidden" name="format" value={format} />
                  {format === "xero" ? (
                    <Field label="Tax rate on journal lines" hint="The name of a no-tax rate in their Xero." className="max-w-xs">
                      <Input name="xeroTaxRate" defaultValue={settings.xeroTaxRate ?? defaultXeroTaxRate(org?.settings.currency)} />
                    </Field>
                  ) : (
                    <input type="hidden" name="xeroTaxRate" value={settings.xeroTaxRate ?? ""} />
                  )}
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Our account</th>
                        <th>{theirs}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chart.map((a) => (
                        <tr key={a.id}>
                          <td className="font-mono text-xs">{a.code}</td>
                          <td>{a.name}</td>
                          <td>
                            <Input name={`map.${a.id}`} defaultValue={settings.map?.[a.id] ?? ""} placeholder={format === "xero" ? a.code : a.name} className="h-8" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <SubmitButton>Save names</SubmitButton>
                </ActionForm>
              ) : (
                <p className="text-sm text-ink-2">The owner or the accountant names our accounts as theirs here.</p>
              )}
            </Card>
          ) : null}
        </div>
        <div className="space-y-4">
          <Card title="A login for your accountant">
            <p className="text-sm text-ink-2">An accountant login sees every screen, downloads this file and works in the books (journal entries, the bank, budgets, closing a month). It cannot change orders, stock or anything else.</p>
            {accountants.length ? (
              <ul className="mt-3 space-y-1 text-sm">
                {accountants.map((a) => (
                  <li key={a.email}>
                    {a.name} <span className="text-ink-3">· {a.email}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {ctx.role === "owner" ? (
              <Link href="/settings#people" className="mt-3 inline-block text-sm text-brand hover:underline">
                {accountants.length ? "Manage people with access" : "Add your accountant in Settings"}
              </Link>
            ) : null}
          </Card>
        </div>
      </div>
    </>
  );
}
