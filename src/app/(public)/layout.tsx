import { cookies } from "next/headers";
import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";

/** Pages anyone can read without signing in: how each kind of business uses it, pricing, status, what changed. */
export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  // Someone already signed in came here from inside the app; give them the way back rather than a sign-in button.
  const signedIn = (await cookies()).has("kw_session");
  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5">
          <Link href="/pricing" className="inline-flex">
            <Wordmark size={26} />
          </Link>
          <nav className="flex items-center gap-5 text-[13px] text-ink-2">
            <Link href="/for" className="hover:text-ink">
              For your business
            </Link>
            <Link href="/pricing" className="hover:text-ink">
              Pricing
            </Link>
            <Link href="/changelog" className="hover:text-ink">
              What changed
            </Link>
            <Link href="/trust" className="hover:text-ink">
              Trust
            </Link>
            <Link href="/status" className="hover:text-ink">
              Status
            </Link>
            <Link href={signedIn ? "/" : "/login"} className="rounded bg-brand px-3 py-1.5 font-medium text-white hover:bg-brand-dark">
              {signedIn ? "Back to the app" : "Sign in"}
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-5 py-10">{children}</main>
      <footer className="mx-auto max-w-5xl px-5 pb-10 text-xs text-ink-3">Kitwise · one system for small businesses that sell, make, buy, serve and bill.</footer>
    </div>
  );
}
