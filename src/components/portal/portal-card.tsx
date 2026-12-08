import Link from "@/components/ui/link";
import type { DbOrTx } from "@/lib/db";
import { eq } from "drizzle-orm";
import { orgs } from "@/lib/db/schema";
import { Card } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Select } from "@/components/ui/fields";
import { portalAddresses } from "@/modules/portal/service";
import { officePortalLinkAction, officePortalPreviewAction } from "@/modules/portal/actions";

/** On a customer's page: is the portal on, who can sign in, a link to send by hand, and the office's own look at it. */
export async function PortalCard({ db, orgId, customerId }: { db: DbOrTx; orgId: string; customerId: string }) {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const on = !!org?.settings.portal?.enabled;
  const addresses = await portalAddresses(db, orgId, customerId);
  return (
    <Card title="Customer portal">
      <p className="text-sm text-ink-2">
        {on ? (addresses.length ? `Anyone at ${addresses.length === 1 ? "this address" : "these addresses"} can sign in with a link sent by email.` : "Add an email to the customer or a contact so they can sign in.") : "The portal is off. "}
        {!on ? (
          <Link href="/settings/connections#portal" className="text-brand hover:underline">
            Switch it on
          </Link>
        ) : null}
      </p>
      {addresses.length ? <p className="mt-1 text-xs text-ink-3">{addresses.join(", ")}</p> : null}
      <div className="mt-3 space-y-2" data-write>
        <form action={officePortalPreviewAction}>
          <input type="hidden" name="customerId" value={customerId} />
          <button type="submit" className="text-sm text-brand hover:underline">
            See the portal as this customer
          </button>
        </form>
        {on && addresses.length ? (
          <ActionForm action={officePortalLinkAction} className="flex items-center gap-2">
            <input type="hidden" name="customerId" value={customerId} />
            <Select name="email" className="h-8 py-0 text-xs">
              {addresses.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
            <SubmitButton variant="secondary" size="sm">
              Make a sign-in link
            </SubmitButton>
          </ActionForm>
        ) : null}
      </div>
    </Card>
  );
}
