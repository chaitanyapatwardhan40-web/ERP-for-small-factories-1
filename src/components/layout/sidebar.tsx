"use client";

import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { Mark } from "@/components/brand";
import { DEFAULT_MODES, type Modes } from "@/lib/modes";
import { navFor } from "@/lib/nav";

export function Sidebar({ orgName, modes = DEFAULT_MODES }: { orgName: string; modes?: Modes }) {
  const pathname = usePathname();
  const nav = navFor(modes);
  const isActive = (href: string) => {
    if (href === "/") return pathname === "/";
    // Longest matching href wins so /purchasing/shortages doesn't light /purchasing.
    const all = nav.flatMap((g) => g.items.map((i) => i.href)).filter((h) => h !== "/" && pathname.startsWith(h));
    const best = all.sort((a, b) => b.length - a.length)[0];
    return best === href;
  };
  return (
    <aside className="flex h-screen w-56 shrink-0 flex-col bg-side text-side-text">
      <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
        <Mark size={26} className="shrink-0 text-brand" />
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium leading-tight text-white">{orgName}</div>
          <div className="text-[11px] leading-tight text-side-muted">Kitwise</div>
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 pb-4 text-[13px]">
        {nav.map((g) => (
          <div key={g.label} className="mb-1.5">
            {g.label ? <div className="px-2 pb-1 pt-3 text-[10.5px] font-medium uppercase tracking-[0.08em] text-side-muted">{g.label}</div> : null}
            {g.items.map((i) => (
              <Link
                key={i.href}
                href={i.href}
                className={`block rounded px-2 py-[5px] ${isActive(i.href) ? "bg-brand font-medium text-white" : "hover:bg-side-2 hover:text-white"}`}
              >
                {i.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
