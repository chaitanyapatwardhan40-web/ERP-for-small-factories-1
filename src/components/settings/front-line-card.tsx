import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { pickLocations } from "@/lib/pick";
import { qrSvg, siteOrigin } from "@/lib/qr";
import { fmtDateTime } from "@/lib/money";
import { Card } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select } from "@/components/ui/fields";
import { createDeviceLinkAction, newDeviceLinkAction, revokeDeviceAction, updateDeviceAction } from "@/modules/frontline/actions";
import { listDevices } from "@/modules/frontline/service";

/**
 * Settings: the phones and tablets people use on the floor. A device is set
 * up by opening a one-time link on it (or scanning its QR code); after that
 * people sign in there with their PIN from People.
 */
export async function FrontLineCard({ orgId }: { orgId: string }) {
  const db = await getDb();
  const [rows, locs] = await Promise.all([deviceRows(orgId), pickLocations(db, orgId)]);
  return (
    <Card title="Front line devices">
      <p className="mb-3 text-sm text-ink-2">
        Phones and tablets on the floor open{" "}
        <Link href="/go" className="text-brand hover:underline">
          /go
        </Link>
        . People sign in there with the PIN set on{" "}
        <Link href="/people" className="text-brand hover:underline">
          People
        </Link>{" "}
        and see only their jobs, deliveries, counts and projects. A shared tablet signs the person out after two quiet minutes.
      </p>
      {rows.length ? (
        <ul className="mb-4 divide-y divide-line rounded border border-line">
          {rows.map(({ d, location, link, qr }) => (
            <li key={d.id} className="space-y-2 px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium">{d.name}</span>{" "}
                  <span className="text-ink-3">
                    {d.kind === "shared" ? "shared tablet" : "own phone"}
                    {location ? ` · ${location}` : ""}
                  </span>
                </span>
                <span className="text-xs text-ink-3">
                  {d.enrolledAt ? `Set up ${fmtDateTime(d.enrolledAt)}${d.lastSeenAt ? ` · last sign-in ${fmtDateTime(d.lastSeenAt)}` : ""}` : link ? "Waiting to be set up" : "Set-up link expired"}
                </span>
              </div>
              {link && qr ? (
                <div className="flex items-start gap-3 rounded bg-paper p-2">
                  <div role="img" aria-label={`QR code: ${link}`} className="h-24 w-24 shrink-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: qr }} />
                  <div className="min-w-0 text-xs text-ink-2">
                    <p className="mb-1">Scan this with the phone&apos;s camera, or open the link on it. It works once, until {fmtDateTime(d.joinExpiresAt)}.</p>
                    <code className="block break-all rounded border border-line bg-white px-2 py-1 font-mono text-[11px] text-ink" data-join-link={link}>
                      {link}
                    </code>
                  </div>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {!d.enrolledAt && !link ? (
                  <form action={newDeviceLinkAction}>
                    <input type="hidden" name="id" value={d.id} />
                    <Button type="submit" variant="secondary" size="sm">
                      New set-up link
                    </Button>
                  </form>
                ) : null}
                <details className="text-xs">
                  <summary className="cursor-pointer text-brand">Change</summary>
                  <ActionForm action={updateDeviceAction} className="mt-2 space-y-2">
                    <input type="hidden" name="id" value={d.id} />
                    <FormGrid cols={3}>
                      <Field label="Name">
                        <Input name="name" defaultValue={d.name} />
                      </Field>
                      <Field label="Kind">
                        <Select name="kind" defaultValue={d.kind}>
                          <option value="shared">Shared tablet</option>
                          <option value="personal">Someone&apos;s own phone</option>
                        </Select>
                      </Field>
                      <Field label="Lives at">
                        <Select name="locationId" defaultValue={d.locationId ?? ""}>
                          <option value="">Main stock location</option>
                          {locs.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.code} · {l.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </FormGrid>
                    <SubmitButton size="sm">Save</SubmitButton>
                  </ActionForm>
                </details>
                <form action={revokeDeviceAction} className="ml-auto">
                  <input type="hidden" name="id" value={d.id} />
                  <Button type="submit" variant="ghost" size="sm">
                    Remove
                  </Button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <ActionForm action={createDeviceLinkAction} className="space-y-3">
        <FormGrid cols={3}>
          <Field label="Name">
            <Input name="name" placeholder="Tablet by the saw, Pat's phone" />
          </Field>
          <Field label="Kind">
            <Select name="kind" defaultValue="shared">
              <option value="shared">Shared tablet</option>
              <option value="personal">Someone&apos;s own phone</option>
            </Select>
          </Field>
          <Field label="Lives at" hint="Receiving, moves and counts start here">
            <Select name="locationId" defaultValue="">
              <option value="">Main stock location</option>
              {locs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.name}
                </option>
              ))}
            </Select>
          </Field>
        </FormGrid>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton variant="secondary">Make a set-up link</SubmitButton>
          <span className="text-xs text-ink-3">
            To use this browser instead,{" "}
            <Link href="/go" className="text-brand hover:underline">
              open /go here
            </Link>
            .
          </span>
        </div>
      </ActionForm>
    </Card>
  );
}

/** The company's devices, each with its set-up link and QR code while the link still works. */
async function deviceRows(orgId: string) {
  const db = await getDb();
  const [list, origin] = await Promise.all([listDevices(db, orgId), siteOrigin()]);
  const now = Date.now();
  return Promise.all(
    list.map(async ({ d, location }) => {
      const live = !d.enrolledAt && !!d.joinCode && !!d.joinExpiresAt && d.joinExpiresAt.getTime() > now;
      const link = live ? `${origin}/go/join/${d.joinCode}` : null;
      return { d, location, link, qr: link ? await qrSvg(link) : null };
    }),
  );
}
