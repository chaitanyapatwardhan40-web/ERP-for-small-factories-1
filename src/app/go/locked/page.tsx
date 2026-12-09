import Link from "@/components/ui/link";

export const metadata = { title: "Read-only" };

/** What the floor sees when the company's trial or payments have stopped. */
export default function GoLockedPage() {
  return (
    <div className="mx-auto max-w-md space-y-3 px-4 py-10 text-center">
      <h1 className="text-xl font-semibold">This company is read-only</h1>
      <p className="text-sm text-ink-2">Its trial or its payments have stopped. Nothing is deleted. The owner chooses a version in Billing on a computer, and this screen comes back.</p>
      <Link href="/go" className="inline-block text-sm text-brand hover:underline">
        Try again
      </Link>
    </div>
  );
}
