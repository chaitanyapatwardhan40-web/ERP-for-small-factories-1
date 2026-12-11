import Link from "@/components/ui/link";
import { Card } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { cleanCalendar, WEEKDAYS, type ShopCalendar } from "@/lib/schedule";
import { fmtDay, today } from "@/lib/money";
import { addDayOffAction, removeDayOffAction, saveWorkingDaysAction } from "@/modules/schedule/actions";

/** The days the shop works. The schedule counts only these, so a job's dates skip weekends and days off. */
export function WorkingDaysCard({ calendar, canEdit }: { calendar?: Partial<ShopCalendar> | null; canEdit: boolean }) {
  const cal = cleanCalendar(calendar);
  const t = today();
  const coming = cal.closed.filter((d) => d >= t);
  return (
    <Card title="Working days">
      <div id="working-days" className="scroll-mt-24 space-y-4">
        <ActionForm action={saveWorkingDaysAction} className="space-y-3">
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <label key={d} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" name="days" value={d} defaultChecked={cal.days.includes(d)} disabled={!canEdit} /> {WEEKDAYS[d]}
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-3">
            The <Link href="/schedule" className="text-brand hover:underline">schedule</Link> gives each step its days from these and from the hours a day on each{" "}
            <Link href="/items/work-centers" className="text-brand hover:underline">work center</Link>. A work center that runs two shifts has 16 hours a day.
          </p>
          {canEdit ? <SubmitButton variant="secondary">Save working days</SubmitButton> : null}
        </ActionForm>
        <div>
          <div className="mb-1 text-xs font-medium text-ink-2">Days off</div>
          {coming.length ? (
            <ul className="flex flex-wrap gap-1.5" data-days-off>
              {coming.map((d) => (
                <li key={d} className="flex items-center gap-1 rounded border border-line bg-paper py-0.5 pl-2 pr-1 text-sm">
                  {fmtDay(d)}, {d.slice(0, 4)}
                  {canEdit ? (
                    <form action={removeDayOffAction}>
                      <input type="hidden" name="day" value={d} />
                      <button type="submit" className="rounded px-1 text-ink-3 hover:bg-white hover:text-bad" aria-label={`Remove ${d}`} title="Remove">
                        ×
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">None coming up. Add the holidays the shop closes for.</p>
          )}
          {canEdit ? (
            <ActionForm action={addDayOffAction} className="mt-2 flex items-end gap-2">
              <Input name="day" type="date" required min={t} className="w-44" aria-label="Day off" />
              <SubmitButton variant="secondary">Add a day off</SubmitButton>
            </ActionForm>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
