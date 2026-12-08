import { Suspense } from "react";
import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";
import { IdleSignOut } from "@/components/go/controls";
import { BackButton } from "@/components/layout/back-button";
import { currentDevice, currentPerson } from "@/modules/frontline/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Front line" };

/**
 * The front line: phones and tablets on the floor, in the warehouse, on site.
 * No sidebar, one column, big targets. A shared tablet lets its person go
 * after two quiet minutes.
 */
export default async function GoLayout({ children }: { children: React.ReactNode }) {
  const device = await currentDevice();
  const person = device ? await currentPerson(device) : null;
  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-10 border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-xl items-center justify-between gap-3 px-4">
          <div className="flex shrink-0 items-center gap-2">
            <Suspense fallback={null}>
              <BackButton hideOn="/go" size="lg" />
            </Suspense>
            <Link href="/go" className="inline-flex shrink-0" aria-label="Front line home">
              <Wordmark size={22} />
            </Link>
          </div>
          {device ? (
            <div className="min-w-0 text-right text-sm leading-tight">
              <div className="truncate font-medium">{person?.name ?? device.orgName}</div>
              <div className="truncate text-ink-3">{person ? `${device.orgName} · ${device.name}` : device.name}</div>
            </div>
          ) : null}
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 pb-24 pt-4">{children}</main>
      {device && person && device.kind === "shared" ? <IdleSignOut seconds={120} /> : null}
    </div>
  );
}
