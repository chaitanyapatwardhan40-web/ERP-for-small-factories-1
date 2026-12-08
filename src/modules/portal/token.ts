import { createHmac } from "node:crypto";
import { sameText, serverKey } from "@/lib/secrets";

/**
 * The portal session: a signed cookie naming the company, the customer and
 * the address that signed in. Checked against the customer on every page, so
 * removing a contact or switching the portal off ends it at once.
 */
export const PORTAL_COOKIE = "kw_portal";
export const PORTAL_DAYS = 30;

export type PortalClaim = { orgId: string; customerId: string; email: string; expires: number; preview?: boolean };

function sign(payload: string) {
  return createHmac("sha256", serverKey("portal")).update(payload).digest("base64url");
}

export function portalToken(claim: PortalClaim) {
  const payload = Buffer.from(JSON.stringify({ o: claim.orgId, c: claim.customerId, e: claim.email, x: claim.expires, ...(claim.preview ? { v: 1 } : {}) })).toString("base64url");
  return `p1.${payload}.${sign(payload)}`;
}

export function readPortalToken(token: string | undefined | null, now = Date.now()): PortalClaim | null {
  if (!token?.startsWith("p1.")) return null;
  const [, payload, sig] = token.split(".");
  if (!payload || !sig || !sameText(sig, sign(payload))) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { o?: string; c?: string; e?: string; x?: number; v?: number };
    if (!v.o || !v.c || typeof v.e !== "string" || typeof v.x !== "number" || v.x < now) return null;
    return { orgId: v.o, customerId: v.c, email: v.e, expires: v.x, preview: v.v === 1 };
  } catch {
    return null;
  }
}
