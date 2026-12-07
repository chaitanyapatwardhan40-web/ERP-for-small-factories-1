import { desc, eq, and } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import { Card, PageHeader } from "@/components/ui/page";
import { ImportWizard } from "@/components/forms/import-wizard";
import { fmtDateTime, today } from "@/lib/money";

export const metadata = { title: "Import" };

export default async function ImportPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const history = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.orgId, ctx.orgId), eq(auditLog.action, "import.run")))
    .orderBy(desc(auditLog.createdAt))
    .limit(10);
  return (
    <>
      <PageHeader
        title="Import data"
        description="CSV or Excel, including what QuickBooks, Xero and Sage 100 export. Customers and vendors first, then items, then BOMs, prices and stock, then open invoices, open bills and the trial balance."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card>
            <ImportWizard aiEnabled={!!process.env.ANTHROPIC_API_KEY} today={today()} />
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="How it works">
            <ol className="list-inside list-decimal space-y-1 text-sm text-ink-2">
              <li>Finds the header row and skips titles and blank lines.</li>
              <li>Recognises QuickBooks, Xero and Sage 100 exports; otherwise works out the record type from the headers.</li>
              <li>Shows what will happen: new, updated, skipped, rows that cannot load, and rows that look like records you already have.</li>
              <li>Writes nothing until you press the button. Rows with an existing code, SKU or number update or skip that record.</li>
              <li>Stock counts, open invoices, open bills and the trial balance post to the ledger, against Opening Balance Equity.</li>
            </ol>
          </Card>
          <Card title="Switching from another system">
            <ol className="list-inside list-decimal space-y-1 text-sm text-ink-2">
              <li>Export customers, vendors and items (products and services) and import each.</li>
              <li>Export the open invoices (A/R aging detail) and unpaid bills (A/P aging detail) as of the day you switch.</li>
              <li>Export the trial balance as of the same day; receivables and payables are skipped because the documents carry them.</li>
              <li>Check the balance sheet under Books, Reports. Then stop entering anything in the old system.</li>
            </ol>
          </Card>
          {history.length ? (
            <Card title="Recent imports">
              <ul className="space-y-1 text-sm">
                {history.map((h) => {
                  const d = (h.data ?? {}) as { kind?: string; created?: number; updated?: number; errors?: string[] };
                  return (
                    <li key={h.id}>
                      <span className="text-xs text-ink-3">{fmtDateTime(h.createdAt)}</span> · {d.kind}: {d.created ?? 0} created, {d.updated ?? 0} updated
                      {d.errors?.length ? <span className="text-bad"> · {d.errors.length} errors</span> : null}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
