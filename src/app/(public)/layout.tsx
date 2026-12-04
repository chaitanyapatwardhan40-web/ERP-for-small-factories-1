import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";

/** Pages anyone can read without signing in: pricing, status, what changed. */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5">
          <Link href="/pricing" className="inline-flex">
            <Wordmark size={26} />
          </Link>
          <nav className="flex items-center gap-5 text-[13px] text-ink-2">
            <Link href="/pricing" className="hover:text-ink">
              Pricing
            </Link>
            <Link href="/changelog" className="hover:text-ink">
              What changed
            </Link>
            <Link href="/status" className="hover:text-ink">
              Status
            </Link>
            <Link href="/login" className="rounded bg-brand px-3 py-1.5 font-medium text-white hover:bg-brand-dark">
              Sign in
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-5 py-10">{children}</main>
      <footer className="mx-auto max-w-5xl px-5 pb-10 text-xs text-ink-3">Kitwise · one system for small businesses that sell, make, buy and bill.</footer>
    </div>
  );
}
