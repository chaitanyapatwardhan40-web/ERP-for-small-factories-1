import { and, asc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { employees, locations } from "@/lib/db/schema";
import { getSession } from "@/lib/auth/session";
import { isDemo, sharedSamples } from "@/lib/env";
import { keepsStock } from "@/lib/modes";
import { fmtQty } from "@/lib/money";
import { ownPlacesFirst } from "@/lib/pick";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import Link from "@/components/ui/link";
import { Elapsed, KeyPad } from "@/components/go/controls";
import { Flash, GoCard, Tile, bigInput, bigSelect, Label } from "@/components/go/ui";
import { currentDevice, currentPerson, requireGo } from "@/modules/frontline/session";
import { enrolThisBrowserAction, goSignOutAction, goTimerAction, pinSignInAction } from "@/modules/frontline/actions";
import { arriving, jobsFor, openCounts, projectsFor, runningJob, runningTimer, toShip } from "@/modules/frontline/work";
import { SAMPLE_PINS } from "@/modules/frontline/samples";
import { accessFor } from "@/modules/billing/access";
import { redirect } from "next/navigation";

export default async function GoHome({ searchParams }: { searchParams: Promise<{ done?: string; join?: string; next?: string }> }) {
  const sp = await searchParams;
  const device = await currentDevice();
  if (!device) return <SetUp expired={sp.join === "expired"} />;
  // A company whose trial or payments stopped: the floor sees why, before anyone signs in.
  if ((await accessFor(await getDb(), device.orgId, device.settings)).state === "locked") redirect("/go/locked");
  const person = await currentPerson(device);
  if (!person) return <PinPad orgId={device.orgId} sample={!!device.settings.demoBuiltOn} next={sp.next} message={sp.done} />;
  return <Home done={sp.done} />;
}

/** No device here yet: an owner or the office can set this browser up in one step. */
async function SetUp({ expired }: { expired: boolean }) {
  const session = await getSession();
  const canSetUp = !!session?.org && (session.role === "owner" || session.role === "office");
  const db = await getDb();
  const locs = canSetUp
    ? await db
        .select({ id: locations.id, code: locations.code, name: locations.name })
        .from(locations)
        .where(and(eq(locations.orgId, session!.org!.id), eq(locations.active, true)))
        .orderBy(ownPlacesFirst, asc(locations.code))
    : [];
  const demo = isDemo() || sharedSamples();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">The front line</h1>
      <p className="text-base text-ink-2">
        Phones and tablets on the floor, in the stockroom or on site. People sign in with a PIN and start jobs, receive, move, count and ship by scanning or one tap.
      </p>
      {expired ? <p className="rounded-lg border border-warn/30 bg-warn-soft px-4 py-3 text-base text-warn">That set-up link has expired or was used already. Ask for a new one.</p> : null}
      {canSetUp ? (
        <GoCard title={`Use this ${demo ? "browser" : "device"} for ${session!.org!.name}`}>
          <ActionForm action={enrolThisBrowserAction} className="space-y-3" large>
            <div>
              <Label>Name it</Label>
              <input name="name" className={bigInput} placeholder="Tablet by the saw, Pat's phone…" />
            </div>
            <fieldset className="grid grid-cols-2 gap-2">
              <label className="flex min-h-14 items-center gap-2 rounded-lg border border-line bg-white px-3 text-base">
                <input type="radio" name="kind" value="shared" defaultChecked /> Shared tablet
              </label>
              <label className="flex min-h-14 items-center gap-2 rounded-lg border border-line bg-white px-3 text-base">
                <input type="radio" name="kind" value="personal" /> Someone&apos;s own phone
              </label>
            </fieldset>
            <div>
              <Label>Where it lives (receiving, moves and counts start here)</Label>
              <select name="locationId" className={bigSelect} defaultValue="">
                <option value="">The main stock location</option>
                {locs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </select>
            </div>
            <SubmitButton size="lg" className="w-full">
              Set it up
            </SubmitButton>
            <p className="text-sm text-ink-3">
              {demo ? "In the demo you stay signed in to the office side as well." : "A shared tablet is signed out of the office side, so nobody at it lands in your books."} To set up another phone,
              use Settings, Front line devices, on the office side: it gives a link to open there.
            </p>
          </ActionForm>
        </GoCard>
      ) : (
        <GoCard>
          <p className="text-base">
            This phone or tablet is not set up yet. Ask the owner or the office for a set-up link (Settings, Front line devices) and open it here, or{" "}
            <Link href="/login?next=/go" className="text-brand underline">
              sign in
            </Link>{" "}
            as an owner to set it up yourself.
          </p>
        </GoCard>
      )}
    </div>
  );
}

async function PinPad({ orgId, sample, next, message }: { orgId: string; sample: boolean; next?: string; message?: string }) {
  const db = await getDb();
  const people = sample
    ? await db
        .select({ name: employees.name })
        .from(employees)
        .where(and(eq(employees.orgId, orgId), eq(employees.active, true), isNotNull(employees.pinHash)))
        .orderBy(asc(employees.name))
    : [];
  const hints = people.filter((p) => SAMPLE_PINS[p.name]);
  return (
    <div className="space-y-4">
      <Flash message={message} />
      <h1 className="text-center text-2xl font-semibold">Enter your PIN</h1>
      <ActionForm action={pinSignInAction} large>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <KeyPad name="pin" label="PIN" masked submitLabel="Sign in" autoFocus />
      </ActionForm>
      {hints.length ? (
        <div className="rounded-lg border border-line bg-white px-4 py-3 text-sm text-ink-2">
          <div className="mb-1 font-medium text-ink">Sample company PINs</div>
          {hints.map((h) => (
            <div key={h.name} className="flex justify-between">
              <span>{h.name}</span>
              <span className="font-mono">{SAMPLE_PINS[h.name]}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

async function Home({ done }: { done?: string }) {
  const ctx = await requireGo();
  const db = await getDb();
  const { modes } = ctx;
  const stock = keepsStock(modes);
  const goods = modes.make || modes.stock || modes.sellOnline;
  const [job, timer, jobs, inbound, counts, ship, projectList] = await Promise.all([
    modes.make ? runningJob(db, ctx.orgId, ctx.employee.id) : Promise.resolve(null),
    modes.serve ? runningTimer(db, ctx.orgId, ctx.employee.id) : Promise.resolve(null),
    modes.make ? jobsFor(db, ctx.orgId, ctx.employee.id) : Promise.resolve(null),
    stock ? arriving(db, ctx.orgId) : Promise.resolve([]),
    stock ? openCounts(db, ctx.orgId) : Promise.resolve([]),
    goods ? toShip(db, ctx.orgId) : Promise.resolve(null),
    modes.serve ? projectsFor(db, ctx.orgId, ctx.employee.id) : Promise.resolve([]),
  ]);
  return (
    <div className="space-y-4">
      <Flash message={done} />
      {job ? (
        <GoCard tone="live" title="On the clock">
          <Link href={`/go/op/${job.op.id}`} className="block">
            <div className="text-lg font-semibold">
              {job.wo.number} · {job.op.name}
            </div>
            <div className="text-base text-ink-2">
              {job.sku} · {job.itemName} · {fmtQty(job.op.qtyComplete)} of {fmtQty(job.wo.qty)} done
            </div>
            <div className="mt-1 text-2xl">
              <Elapsed since={job.entry.startedAt.toISOString()} />
            </div>
          </Link>
          <Link href={`/go/op/${job.op.id}`} className="mt-3 flex h-14 items-center justify-center rounded-lg bg-brand text-lg font-semibold text-white">
            Pause or done
          </Link>
        </GoCard>
      ) : null}
      {timer ? (
        <GoCard tone="live" title="Timer running">
          <div className="text-lg font-semibold">
            {timer.project.number} · {timer.project.name}
          </div>
          <div className="mt-1 text-2xl">
            <Elapsed since={(timer.entry.startedAt ?? new Date()).toISOString()} />
          </div>
          <form action={goTimerAction} className="mt-3">
            <input type="hidden" name="projectId" value={timer.project.id} />
            <input type="hidden" name="stop" value={timer.entry.id} />
            <button className="h-14 w-full rounded-lg bg-brand text-lg font-semibold text-white">Stop the timer</button>
          </form>
        </GoCard>
      ) : null}
      <Tile href="/go/scan" title="Scan" detail="A traveler, a delivery, a label or a shelf" tone="brand" />
      <div className="grid gap-3">
        {jobs ? <Tile href="/go/jobs" title={jobs.filtered ? "My jobs" : "Jobs"} detail="Start, pause, done" count={jobs.jobs.length} /> : null}
        {modes.serve ? <Tile href="/go/projects" title="Projects" detail="Time and expenses" count={projectList.filter((p) => p.mine).length || projectList.length} /> : null}
        {stock ? <Tile href="/go/receive" title="Receive" detail="What is due in" count={inbound.length} /> : null}
        {ship ? <Tile href="/go/ship" title="Ship" detail="Orders ready to go" count={ship.orders.filter((o) => o.ready).length + ship.drafts.length} /> : null}
        {stock ? <Tile href="/go/move" title="Move stock" detail="From one place to another" /> : null}
        {stock ? <Tile href="/go/counts" title="Count" detail="Count sheets and spot counts" count={counts.length} /> : null}
      </div>
      <form action={goSignOutAction}>
        <button className="h-14 w-full rounded-lg border border-line bg-white text-lg">Sign out {ctx.employee.name.split(" ")[0]}</button>
      </form>
    </div>
  );
}
