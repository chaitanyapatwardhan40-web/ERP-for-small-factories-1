import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { peekPortalLink } from "@/modules/portal/service";
import { redeemPortalLinkAction } from "@/modules/portal/actions";

/**
 * Where a sign-in link lands. The link is used only when the person presses
 * the button: mail scanners that open links to check them do not sign anyone
 * in, and do not use the link up.
 */
export default async function PortalLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getDb();
  const link = await peekPortalLink(db, token);
  if (!link?.usable) {
    return (
      <div className="mx-auto max-w-md rounded border border-line bg-white p-6 text-center">
        <p className="font-medium">This link has been used or has run out.</p>
        <Link href="/portal" className="mt-3 inline-block text-sm text-brand hover:underline">
          Ask for a new one
        </Link>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-md rounded border border-line bg-white p-6 text-center">
      <p className="text-sm text-ink-2">{link.org}</p>
      <p className="mt-1 font-medium">
        Sign in as {link.email} for {link.customer}
      </p>
      <form action={redeemPortalLinkAction} className="mt-4">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className="h-10 w-full rounded bg-brand px-4 font-medium text-white hover:bg-brand-dark">
          Sign in
        </button>
      </form>
    </div>
  );
}
