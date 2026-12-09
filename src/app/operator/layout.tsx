import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";
import { requireOperator } from "@/lib/operator";

export const metadata = { title: "Operator" };

/** For the people who run this Kitwise site (KITWISE_OPERATORS): companies, status, backups. */
export default async function OperatorLayout({ children }: { children: React.ReactNode }) {
  const op = await requireOperator();
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex flex-wrap items-center gap-4 border-b border-line bg-white px-5 py-3 text-sm">
        <Wordmark size={22} />
        <span className="text-ink-3">Operator</span>
        <nav className="flex gap-3">
          <Link href="/operator" className="text-brand hover:underline">
            Companies
          </Link>
          <Link href="/operator/status" className="text-brand hover:underline">
            Status
          </Link>
          <Link href="/operator/backups" className="text-brand hover:underline">
            Backups
          </Link>
        </nav>
        <span className="ml-auto text-ink-3">{op.user.email}</span>
        <Link href="/" className="text-brand hover:underline">
          Kitwise
        </Link>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-6">{children}</main>
    </div>
  );
}
