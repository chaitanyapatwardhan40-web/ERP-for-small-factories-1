"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { parentOf } from "./back-link";

/**
 * Back, the way a phone app has it: to the page you came from in this tab, or, when this page was
 * opened straight from outside (a link in an email, a scanned code, a bookmark), up to the page it
 * belongs to. Hidden when there is nowhere to go.
 *
 * The pages visited in this tab are kept in sessionStorage, so Back goes back through history only
 * when the page before is one of ours and never leaves the app. A new query on the same page (a
 * filter, a note after saving) replaces the last step rather than adding one, so the count errs
 * short: at worst Back goes up a level instead of back.
 */
const KEY = "kw_trail";
const MAX = 50;

let canBack = false;
let firstInDocument = true;
let poppedTo: string | null = null;
const listeners = new Set<() => void>();

function here() {
  const q = new URLSearchParams(window.location.search).toString();
  return q ? `${window.location.pathname}?${q}` : window.location.pathname;
}

const pathOf = (url: string) => url.split("?")[0];

function readTrail(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeTrail(trail: string[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(trail.slice(-MAX)));
  } catch {
    // Storage is off: Back goes up a level instead.
  }
}

function notify() {
  for (const l of listeners) l();
}

/** Start the tab over: after a sign-in or a sign-out the pages before are someone else's session. */
export function resetTrail() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
  canBack = false;
  notify();
}

function record(now: string) {
  let trail = readTrail();
  let popped = poppedTo === now;
  poppedTo = null;
  if (firstInDocument) {
    firstInDocument = false;
    const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    let fromHere = false;
    try {
      fromHere = new URL(document.referrer).origin === window.location.origin;
    } catch {
      // No referrer: opened from outside.
    }
    if (window.history.length <= 1 || (nav?.type === "navigate" && !fromHere)) trail = [];
    if (nav?.type === "back_forward") popped = true;
  }
  const last = trail[trail.length - 1];
  if (last !== undefined && pathOf(last) === pathOf(now)) {
    trail[trail.length - 1] = now;
  } else if (popped) {
    let i = trail.length - 2;
    while (i >= 0 && pathOf(trail[i]) !== pathOf(now)) i--;
    trail = i >= 0 ? [...trail.slice(0, i), now] : [...trail, now];
  } else {
    trail = [...trail, now];
  }
  writeTrail(trail);
  // Where the browser can tell (Chrome, Edge), also check the page before really is one of ours.
  const navigation = (window as { navigation?: { canGoBack?: boolean } }).navigation;
  canBack = trail.length >= 2 && navigation?.canGoBack !== false;
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    poppedTo = here();
  });
  // Back to a page the browser kept frozen: no render runs, so catch the trail up here.
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted || firstInDocument) return;
    poppedTo = here();
    record(here());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function BackButton({ hideOn, size = "sm" }: { hideOn?: string; size?: "sm" | "lg" }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const now = search ? `${pathname}?${search}` : pathname;
  const back = useSyncExternalStore(
    subscribe,
    () => canBack,
    () => false,
  );
  useEffect(() => record(now), [now]);
  if (hideOn && pathname === hideOn) return null;
  const parent = parentOf(pathname, search)?.href ?? null;
  if (!back && !parent) return null;
  const big = size === "lg";
  return (
    <button
      type="button"
      aria-label="Go back"
      onClick={() => (back ? router.back() : router.push(parent!))}
      className={`no-print inline-flex shrink-0 items-center gap-1 rounded border border-line bg-white text-ink-2 hover:bg-paper hover:text-ink active:bg-paper ${big ? "h-10 px-3 text-base" : "h-7 px-2 text-[13px]"}`}
    >
      <svg width={big ? 18 : 14} height={big ? 18 : 14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M10 3 5 8l5 5" />
      </svg>
      Back
    </button>
  );
}

/** Put on the sign-in screens: whoever signs in starts with a clean trail. */
export function TrailReset() {
  useEffect(() => resetTrail(), []);
  return null;
}
