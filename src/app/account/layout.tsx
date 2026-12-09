import Link from "@/components/ui/link";
import { Wordmark } from "@/components/brand";

/** Pages about the person, not the company: reachable even when the company asks for two-factor sign-in first. */
export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-paper">
      <header className="flex items-center justify-between border-b border-line bg-white px-5 py-3">
        <Wordmark size={22} />
        <Link href="/" className="text-sm text-brand hover:underline">
          Back to Kitwise
        </Link>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-6">{children}</main>
    </div>
  );
}
