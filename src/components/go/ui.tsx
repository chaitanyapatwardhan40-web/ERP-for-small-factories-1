import type { ReactNode } from "react";
import Link from "@/components/ui/link";

/**
 * The front line's building blocks: thumb-sized targets, one thing per row,
 * nothing that needs a mouse. Used only under /go.
 */

export function GoPage({ title, back, children, aside }: { title: string; back?: { href: string; label?: string }; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {back ? (
            <Link href={back.href} className="mb-1 inline-block text-base text-brand">
              ← {back.label ?? "Back"}
            </Link>
          ) : null}
          <h1 className="text-2xl font-semibold leading-tight">{title}</h1>
        </div>
        {aside}
      </div>
      {children}
    </div>
  );
}

export function Tile({ href, title, detail, count, tone = "plain" }: { href: string; title: string; detail?: string; count?: number; tone?: "plain" | "brand" }) {
  return (
    <Link
      href={href}
      className={`flex min-h-20 items-center justify-between gap-3 rounded-lg border px-4 py-3 active:scale-[0.99] ${tone === "brand" ? "border-brand bg-brand text-white" : "border-line bg-white"}`}
    >
      <span>
        <span className="block text-lg font-semibold">{title}</span>
        {detail ? <span className={`block text-sm ${tone === "brand" ? "text-white/80" : "text-ink-3"}`}>{detail}</span> : null}
      </span>
      {count !== undefined ? <span className={`min-w-10 rounded-full px-3 py-1 text-center text-lg font-semibold ${tone === "brand" ? "bg-white/20" : "bg-paper"}`}>{count}</span> : null}
    </Link>
  );
}

export function GoCard({ title, children, tone = "plain" }: { title?: ReactNode; children: ReactNode; tone?: "plain" | "live" | "warn" }) {
  const border = tone === "live" ? "border-brand bg-brand-soft" : tone === "warn" ? "border-warn/40 bg-warn-soft" : "border-line bg-white";
  return (
    <section className={`rounded-lg border p-4 ${border}`}>
      {title ? <h2 className="mb-2 text-lg font-semibold">{title}</h2> : null}
      {children}
    </section>
  );
}

/** One record in a list: what it is on the left, the big action on the right. */
export function GoRow({ href, title, detail, right }: { href?: string; title: ReactNode; detail?: ReactNode; right?: ReactNode }) {
  const body = (
    <>
      <span className="min-w-0">
        <span className="block truncate text-lg font-medium">{title}</span>
        {detail ? <span className="block text-sm text-ink-3">{detail}</span> : null}
      </span>
      {right ? <span className="shrink-0">{right}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} className="flex min-h-16 items-center justify-between gap-3 border-b border-line px-1 py-2 last:border-0 active:bg-paper">
      {body}
    </Link>
  ) : (
    <div className="flex min-h-16 items-center justify-between gap-3 border-b border-line px-1 py-2 last:border-0">{body}</div>
  );
}

export function Flash({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <div role="status" className="rounded-lg border border-good/30 bg-good-soft px-4 py-3 text-base font-medium text-good">
      {message}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-line bg-white px-4 py-6 text-center text-base text-ink-3">{children}</p>;
}

export function Label({ children }: { children: ReactNode }) {
  return <span className="mb-1 block text-sm font-medium text-ink-2">{children}</span>;
}

export const bigInput = "h-14 w-full rounded-lg border border-line bg-white px-4 text-lg";
export const bigSelect = "h-14 w-full rounded-lg border border-line bg-white px-3 text-lg";
