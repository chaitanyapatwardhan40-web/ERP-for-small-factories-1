import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { requireOrg } from "@/lib/tenancy";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { deleteViewAction, pinViewAction, saveViewAction, scheduleViewAction, sendViewNowAction } from "@/modules/views/actions";
import { cleanParams, listViews, viewHref } from "@/modules/views/service";

/**
 * Under a list's filter bar: the views saved for it, and a way to save the
 * filters on screen as one. The open view (?view=) shows its pin, schedule and
 * remove controls.
 */
export async function SavedViews({ kind, params, current }: { kind: string; params: Record<string, string | undefined>; current?: string }) {
  const ctx = await requireOrg();
  const db = await getDb();
  const all = await listViews(db, ctx.orgId, kind);
  const clean = cleanParams(params);
  const hasFilters = Object.keys(clean).some((k) => k !== "view");
  const open = all.find((v) => v.id === current);
  const returnTo = open ? `${viewHref(open)}${viewHref(open).includes("?") ? "&" : "?"}view=${open.id}` : viewHref({ kind, params: clean });
  if (!all.length && !hasFilters) return null;
  return (
    <div className="no-print mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      {all.length ? (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs uppercase tracking-wide text-ink-3">Views</span>
          {all.map((v) => (
            <Link
              key={v.id}
              href={`${viewHref(v)}${viewHref(v).includes("?") ? "&" : "?"}view=${v.id}`}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${v.id === current ? "border-brand bg-brand-soft text-brand" : "border-line bg-white text-ink-2 hover:text-ink"}`}
            >
              {v.name}
              {v.pinned ? " ·" : ""}
            </Link>
          ))}
        </span>
      ) : null}
      {open ? (
        <span className="flex flex-wrap items-center gap-2 text-xs">
          <form action={pinViewAction} data-keep="accountant">
            <input type="hidden" name="id" value={open.id} />
            <input type="hidden" name="pinned" value={open.pinned ? "0" : "1"} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <button type="submit" className="text-brand hover:underline">
              {open.pinned ? "Unpin from Today" : "Pin to Today"}
            </button>
          </form>
          <form action={scheduleViewAction} className="flex items-center gap-1" data-keep="accountant">
            <input type="hidden" name="id" value={open.id} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <select name="schedule" defaultValue={open.schedule} className="rounded border border-line bg-white px-1 py-0.5 text-xs">
              <option value="none">not emailed</option>
              <option value="weekly">emailed Mondays</option>
              <option value="daily">emailed daily</option>
            </select>
            <input name="emailTo" defaultValue={open.emailTo ?? ctx.session.user.email} className="w-44 rounded border border-line bg-white px-1.5 py-0.5 text-xs" />
            <button type="submit" className="text-brand hover:underline">
              set
            </button>
          </form>
          <ActionForm action={sendViewNowAction} className="inline" keep="all">
            <input type="hidden" name="id" value={open.id} />
            <SubmitButton variant="ghost" size="sm">
              Email now
            </SubmitButton>
          </ActionForm>
          <form action={deleteViewAction} data-keep="accountant">
            <input type="hidden" name="id" value={open.id} />
            <input type="hidden" name="returnTo" value={viewHref({ kind, params: {} })} />
            <button type="submit" className="text-ink-3 hover:text-bad">
              remove view
            </button>
          </form>
        </span>
      ) : hasFilters ? (
        <ActionForm action={saveViewAction} className="flex items-center gap-1.5" keep="accountant">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="params" value={JSON.stringify(clean)} />
          <div className="w-40">
            <Input name="name" placeholder="Save these filters as…" required />
          </div>
          <label className="flex items-center gap-1 text-xs text-ink-2">
            <input type="checkbox" name="pin" className="accent-brand" /> pin to Today
          </label>
          <SubmitButton variant="secondary" size="sm">
            Save view
          </SubmitButton>
        </ActionForm>
      ) : null}
    </div>
  );
}
