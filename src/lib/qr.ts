import "server-only";
import QRCode from "qrcode";
import { headers } from "next/headers";
import { appUrl } from "@/lib/env";
import { shortPath, SHORT } from "@/modules/frontline/resolve";

/**
 * QR codes on printed paper: a traveler, a pick list, a pack list, a PO, a
 * count sheet, a shelf or product label. Each carries a short link to the
 * site (/q/w/WO-00050), so a phone's own camera opens it, and the scan
 * screen in /go reads the same link.
 */

/** The address people reach this site at, from the request; APP_URL when there is no request. */
export async function siteOrigin(): Promise<string> {
  try {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host");
    if (host) {
      const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(host);
      const proto = h.get("x-forwarded-proto")?.split(",")[0] ?? (local ? "http" : "https");
      return `${proto}://${host}`;
    }
  } catch {
    // Not in a request (a script or a test).
  }
  return appUrl();
}

/** An SVG QR code for a piece of text, black on white with a one-module border. */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#000000", light: "#ffffff" } });
}

/** The full link and its QR for a record. */
export async function recordQr(kind: keyof typeof SHORT, key: string, lot?: string | null) {
  const url = `${await siteOrigin()}${shortPath(kind, key, lot)}`;
  return { url, svg: await qrSvg(url) };
}
