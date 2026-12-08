/**
 * Where to go after signing in, when a page sent someone to sign in first.
 * Only a path on this site: never another host, never back to the sign-in page.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next) return null;
  if (!/^\/(?![/\\])[\w\-/.~%]*(\?[\w\-=&%.~+]*)?$/.test(next)) return null;
  if (next === "/login" || next.startsWith("/login?") || next.startsWith("/register")) return null;
  return next;
}
