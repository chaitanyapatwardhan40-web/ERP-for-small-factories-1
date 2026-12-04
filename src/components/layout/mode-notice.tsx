"use client";

import { usePathname } from "next/navigation";
import Link from "@/components/ui/link";
import { hiddenByModes } from "@/lib/nav";
import type { Modes } from "@/lib/modes";

/** A screen reached by link or bookmark whose part of the system is switched off. */
export function ModeNotice({ modes }: { modes: Modes }) {
  const pathname = usePathname();
  if (!hiddenByModes(pathname, modes)) return null;
  return (
    <div className="no-print border-b border-line bg-white px-6 py-2 text-[13px] text-ink-2">
      This screen belongs to a part of Kitwise this company has switched off, so it is not in the menu.{" "}
      <Link href="/settings#modes" className="text-brand hover:underline">
        Change what you use
      </Link>
    </div>
  );
}
