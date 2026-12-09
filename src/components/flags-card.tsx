import Link from "@/components/ui/link";
import { Card } from "@/components/ui/page";
import { dismissFlagAction } from "@/modules/flags/actions";
import { FLAG_WORDS, type Flag } from "@/modules/flags/service";

/** Worth a look: each flag with what it rests on, and a way to put it aside for two weeks. */
export function FlagsCard({ flags, canDismiss, max = 6 }: { flags: Flag[]; canDismiss: boolean; max?: number }) {
  if (!flags.length) return null;
  const shown = flags.slice(0, max);
  return (
    <Card title="Worth a look" className="mb-5" padded={false} actions={<span className="text-xs text-ink-3">From what is on file; each says what it rests on.</span>}>
      <ul className="divide-y divide-line">
        {shown.map((f) => (
          <li key={f.key} className="flex items-start justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="text-xs font-medium uppercase tracking-wide text-ink-3">{FLAG_WORDS[f.kind]}</div>
              <Link href={f.href} className="font-medium text-brand hover:underline">
                {f.title}
              </Link>
              <p className="mt-0.5 text-sm text-ink-2">{f.evidence}</p>
            </div>
            {canDismiss ? (
              <form action={dismissFlagAction} data-keep="accountant" className="shrink-0">
                <input type="hidden" name="key" value={f.key} />
                <button type="submit" className="text-xs text-ink-3 hover:text-ink" title="Hidden for two weeks; it comes back then if it still holds.">
                  Not now
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {flags.length > shown.length ? <p className="border-t border-line px-4 py-2 text-xs text-ink-3">{flags.length - shown.length} more; ask the assistant &ldquo;anything I should know&rdquo; for all of them.</p> : null}
    </Card>
  );
}
