import { cookies } from "next/headers";
import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";
import { getDb } from "@/lib/db";
import { PORTAL_COOKIE } from "@/modules/portal/token";
import { portalWho } from "@/modules/portal/service";
import { portalSignOutAction } from "@/modules/portal/actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customer portal" };

/** The customer portal: the company's customers see their own orders, tracking, invoices and statement, and send POs. */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb();
  const who = await portalWho(db, (await cookies()).get(PORTAL_COOKIE)?.value);
  return (
    <div className="min-h-screen bg-paper">
      {who?.preview ? (
        <div className="border-b border-warn/20 bg-warn-soft px-5 py-1.5 text-center text-xs text-warn">
          The office&apos;s preview: this is what {who.customer.name} sees.{" "}
          <Link href={`/customers/${who.customer.id}`} className="underline">
            Back to the customer
          </Link>
        </div>
      ) : null}
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-4 px-5">
          {who ? (
            <Link href="/portal" className="min-w-0 truncate text-[15px] font-semibold">
              {who.org.settings.company?.legalName || who.org.name}
            </Link>
          ) : (
            <Wordmark size={24} />
          )}
          {who ? (
            <div className="flex shrink-0 items-center gap-3 text-[13px] text-ink-2">
              <span className="hidden truncate sm:inline">
                {who.customer.name} · {who.email}
              </span>
              <form action={portalSignOutAction}>
                <button type="submit" className="hover:text-ink">
                  Sign out
                </button>
              </form>
            </div>
          ) : null}
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-5 py-8">{children}</main>
    </div>
  );
}
