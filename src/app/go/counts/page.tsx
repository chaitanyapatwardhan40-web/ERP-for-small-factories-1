import { getDb } from "@/lib/db";
import { GoCard, GoPage, GoRow, Empty, Label, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goStartCountAction } from "@/modules/frontline/actions";
import { homeLocation, openCounts, stockLocations } from "@/modules/frontline/work";

/** Count sheets the office has opened, and a way to count one place now. */
export default async function CountsPage() {
  const ctx = await requireGo();
  const db = await getDb();
  const [sheets, locs, home] = await Promise.all([openCounts(db, ctx.orgId), stockLocations(db, ctx.orgId), homeLocation(db, ctx.orgId, ctx.device.locationId)]);
  return (
    <GoPage title="Count" back={{ href: "/go", label: "Home" }}>
      {sheets.length ? (
        <GoCard title="Sheets to count">
          {sheets.map((s) => (
            <GoRow
              key={s.s.id}
              href={`/go/count/${s.s.id}`}
              title={`${s.s.number} · ${s.s.scope}`}
              detail={s.left ? `${s.left} line${s.left > 1 ? "s" : ""} left` : "All counted"}
              right={<span className="rounded-full bg-paper px-3 py-1 text-lg font-semibold">{s.left}</span>}
            />
          ))}
        </GoCard>
      ) : (
        <Empty>No count sheets open. The office starts them, or count one place below.</Empty>
      )}
      <GoCard title="Count one place now">
        <form action={goStartCountAction} className="space-y-3">
          <input type="hidden" name="kind" value="location" />
          <div>
            <Label>Place</Label>
            <select name="id" defaultValue={home ?? ""} className={bigSelect}>
              {locs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.name}
                </option>
              ))}
            </select>
          </div>
          <button className="h-14 w-full rounded-lg bg-brand text-lg font-semibold text-white active:bg-brand-dark">Start counting</button>
        </form>
      </GoCard>
    </GoPage>
  );
}
