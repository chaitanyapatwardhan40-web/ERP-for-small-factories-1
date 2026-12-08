import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { databaseUrl } from "@/lib/env";

/**
 * Keys a company gives us for outside services (EasyPost, Shopify) and the
 * secrets its webhooks are signed with are stored sealed: AES-256-GCM under a
 * key derived from the server's own secret (KITWISE_SECRET_KEY, else
 * SESSION_SECRET, else the database address, which is secret on any real
 * deployment). If that secret changes, a sealed key no longer opens and the
 * owner is asked to enter it again; nothing else breaks.
 */
function sealKey() {
  const base = process.env.KITWISE_SECRET_KEY || process.env.SESSION_SECRET || databaseUrl() || "kitwise-local";
  return createHash("sha256").update(`kitwise-seal:${base}`).digest();
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

export function unseal(sealed: string | null | undefined): string | null {
  if (!sealed?.startsWith("v1.")) return null;
  const [, iv, tag, data] = sealed.split(".");
  if (!iv || !tag || data === undefined) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function sealJson(value: Record<string, string | undefined>): string {
  return seal(JSON.stringify(value));
}

export function unsealJson(sealed: string | null | undefined): Record<string, string> | null {
  const plain = unseal(sealed);
  if (plain === null) return null;
  try {
    const v: unknown = JSON.parse(plain);
    return v && typeof v === "object" ? (v as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/** A signing key for one purpose (portal sessions, say), from the same server secret. */
export function serverKey(purpose: string) {
  const base = process.env.KITWISE_SECRET_KEY || process.env.SESSION_SECRET || databaseUrl() || process.env.VERCEL_PROJECT_PRODUCTION_URL || "kitwise-local";
  return createHash("sha256").update(`kitwise-${purpose}:${base}`).digest();
}

/** A random token for links and keys: url-safe, 32 bytes unless told otherwise. */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

/** Compare two strings without leaking where they differ. */
export function sameText(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
