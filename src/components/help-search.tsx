"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import type { HelpEntry } from "@/content/help";

/** The help index with a search box; filtering happens in the browser. */
export function HelpSearch({ entries, initial = "" }: { entries: HelpEntry[]; initial?: string }) {
  const [q, setQ] = useState(initial);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return entries;
    const terms = needle.split(/\s+/);
    return entries.filter((e) => {
      const hay = [e.title, e.section, ...e.steps, ...(e.keywords ?? [])].join(" ").toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [q, entries]);
  const sections = Array.from(new Set(shown.map((e) => e.section)));
  return (
    <div>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="How do I… receive a delivery, invoice a shipment, add a user"
        className="w-full rounded border border-line bg-white px-3 py-2 text-sm"
        autoFocus
      />
      {!shown.length ? <p className="mt-4 text-sm text-ink-3">Nothing matches. Try other words, or write to support (below).</p> : null}
      {sections.map((section) => (
        <section key={section} className="mt-6">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-3">{section}</h2>
          <div className="space-y-2">
            {shown
              .filter((e) => e.section === section)
              .map((e) => (
                <details key={e.slug} id={e.slug} className="rounded-md border border-line bg-white shadow-xs" open={!!q.trim()}>
                  <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium">{e.title}</summary>
                  <div className="border-t border-line px-4 py-3">
                    <ol className="list-decimal space-y-1 pl-5 text-sm">
                      {e.steps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ol>
                    {e.href ? (
                      <Link href={e.href} className="mt-2 inline-block text-sm text-brand hover:underline">
                        Go there →
                      </Link>
                    ) : null}
                  </div>
                </details>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
