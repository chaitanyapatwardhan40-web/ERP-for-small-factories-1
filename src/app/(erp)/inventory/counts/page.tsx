import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { addDays, fmtDate, today } from "@/lib/money";
import { Badge, Card, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select } from "@/components/ui/fields";
import { LinkButton } from "@/components/ui/button";
import { pickLocations } from "@/lib/pick";
import { createCountAction } from "@/modules/counts/actions";
import { COUNT_EVERY_DAYS, TOLERANCE, accuracyByLocation, dueForCounting, listCounts } from "@/modules/counts/service";

export const metadata = { title: "Cycle counts" };

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n)}%`);

/** Count sheets, what is due, and how right the book has been by place. */
export default async function CountsPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const from = addDays(today(), -90);
  const [sheets, due, byLocation, locs] = await Promise.all([listCounts(db, ctx.orgId), dueForCounting(db, ctx.orgId), accuracyByLocation(db, ctx.orgId, from), pickLocations(db, ctx.orgId)]);
  const lines = byLocation.reduce((n, l) => n + l.lines, 0);
  const right = byLocation.reduce((n, l) => n + l.right, 0);
  const overall = lines ? (right / lines) * 100 : null;
  const dueBy = (c: string) => due.filter((d) => d.cls === c).length;
  const open = sheets.filter((s) => s.status === "open" || s.status === "review");
  return (
    <>
      <PageHeader
        title="Cycle counts"
        description="Count a few places or products often instead of everything once a year. Differences post as adjustments when you approve them."
        crumbs={[{ href: "/inventory", label: "Inventory" }]}
        actions={
          <LinkButton href="/print/labels?kind=location" variant="secondary">
            Shelf labels
          </LinkButton>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Count accuracy, 90 days"
          value={pct(overall)}
          tone={overall === null ? undefined : overall >= 95 ? "good" : overall >= 85 ? "warn" : "bad"}
          hint={lines ? `${right} of ${lines} lines right` : "no counts posted yet"}
        />
        <Stat label="Due for counting" value={due.length} hint={`A ${dueBy("A")} · B ${dueBy("B")} · C ${dueBy("C")}`} />
        <Stat label="Sheets open" value={open.length} hint={`${open.filter((s) => s.status === "review").length} waiting for review`} />
        <Stat label="How often" value="A 30 · B 90 · C 180" hint="days between counts, by class" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Count sheets" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Sheet</th>
                  <th>What</th>
                  <th>Status</th>
                  <th className="num">Counted</th>
                  <th>Started</th>
                  <th>Posted</th>
                </tr>
              </thead>
              <tbody>
                {sheets.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/inventory/counts/${s.id}`} className="font-medium text-brand hover:underline">
                        {s.number}
                      </Link>
                    </td>
                    <td>
                      {s.scope} {s.blind ? null : <Badge>book shown</Badge>}
                    </td>
                    <td>
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="num">
                      {s.counted} of {s.lines}
                    </td>
                    <td>{fmtDate(s.createdAt)}</td>
                    <td>{s.postedAt ? fmtDate(s.postedAt) : ""}</td>
                  </tr>
                ))}
                {!sheets.length ? (
                  <tr>
                    <td colSpan={6} className="text-ink-3">
                      No count sheets yet. Start one on the right; people count it on a phone or tablet under /go, or on the printed sheet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
          <Card title="Accuracy by place, last 90 days" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Place</th>
                  <th className="num">Lines counted</th>
                  <th className="num">Right</th>
                  <th className="num">Accuracy</th>
                </tr>
              </thead>
              <tbody>
                {byLocation.map((l) => (
                  <tr key={l.locationId}>
                    <td>
                      <span className="font-mono text-xs">{l.location}</span> <span className="text-ink-3">{l.locationName}</span>
                    </td>
                    <td className="num">{l.lines}</td>
                    <td className="num">{l.right}</td>
                    <td className={`num ${l.pct === null ? "" : l.pct >= 95 ? "text-good" : l.pct >= 85 ? "text-warn" : "text-bad"}`}>{pct(l.pct)}</td>
                  </tr>
                ))}
                {!byLocation.length ? (
                  <tr>
                    <td colSpan={4} className="text-ink-3">
                      Accuracy shows once a count is posted.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <p className="border-t border-line px-4 py-2 text-xs text-ink-3">
              A line is right when the count matches the book within its class: A exactly, B within {TOLERANCE.B * 100}%, C within {TOLERANCE.C * 100}%. Classes come from the last 12 months of use by
              value: A is the top 80%, B the next 15%, C the rest.
            </p>
          </Card>
        </div>
        <Card title="Start a count">
          <ActionForm action={createCountAction} className="space-y-3">
            <fieldset className="space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" value="due" defaultChecked /> What is due ({due.length} product{due.length === 1 ? "" : "s"}, up to 25 lines)
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" value="location" /> One place
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" value="class" /> One class
              </label>
            </fieldset>
            <FormGrid cols={2}>
              <Field label="Place">
                <Select name="locationId" defaultValue="">
                  <option value="">Pick one</option>
                  {locs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} · {l.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Class">
                <Select name="abcClass" defaultValue="A">
                  <option value="A">A (every {COUNT_EVERY_DAYS.A} days)</option>
                  <option value="B">B (every {COUNT_EVERY_DAYS.B} days)</option>
                  <option value="C">C (every {COUNT_EVERY_DAYS.C} days)</option>
                </Select>
              </Field>
            </FormGrid>
            <Field label="Note for the counter">
              <Input name="notes" placeholder="Optional" />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="blind" defaultChecked /> Blind: the counter does not see the book
            </label>
            <SubmitButton>Start the sheet</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
