import { createHmac } from "node:crypto";
import { sameText } from "@/lib/secrets";

/**
 * EasyPost's REST API, the few calls labels need: rate a shipment, buy a
 * rate, refund a label, set up the tracking webhook. The key goes as the
 * user name of HTTP basic auth. Weights are ounces, sizes inches.
 * EASYPOST_API_BASE points the calls elsewhere (the test suite's fake).
 */
const BASE = () => (process.env.EASYPOST_API_BASE ?? "https://api.easypost.com/v2").replace(/\/$/, "");

export type EpAddress = {
  name?: string;
  company?: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone?: string;
  email?: string;
};
export type EpParcel = { length: number; width: number; height: number; weight: number };
export type EpRate = { id: string; carrier: string; service: string; rate: string; currency?: string; delivery_days?: number | null; est_delivery_days?: number | null; mode?: string };
export type EpShipment = {
  id: string;
  mode?: "test" | "production";
  rates?: EpRate[];
  selected_rate?: EpRate | null;
  tracking_code?: string | null;
  postage_label?: { label_url?: string | null; label_pdf_url?: string | null } | null;
  tracker?: { public_url?: string | null; status?: string | null } | null;
  refund_status?: "submitted" | "refunded" | "rejected" | null;
  messages?: { carrier?: string; message?: string; type?: string }[];
};

export class EasyPostError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export function easypost(apiKey: string, fetchFn: Fetch = fetch) {
  const auth = `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchFn(`${BASE()}${path}`, {
        method,
        headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new EasyPostError(`EasyPost could not be reached (${e instanceof Error ? e.message : "network"}). Try again in a minute.`, 0);
    }
    const text = await res.text();
    let json: { error?: { code?: string; message?: string; errors?: { field?: string; message?: string }[] } } & Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      // EasyPost answers JSON; anything else is a proxy page.
    }
    if (!res.ok) {
      const detail = json.error?.errors?.map((e) => [e.field, e.message].filter(Boolean).join(": ")).join("; ");
      const message = json.error?.message ?? `EasyPost answered ${res.status}`;
      if (res.status === 401) throw new EasyPostError("EasyPost did not accept the key. Check it in Settings → Connections.", 401, json.error?.code);
      throw new EasyPostError(detail ? `${message} (${detail})` : message, res.status, json.error?.code);
    }
    return json as T;
  }
  return {
    /** Checks the key without buying anything. */
    check: () => call<{ addresses?: unknown[] }>("GET", "/addresses?page_size=1"),
    createShipment: (input: { to: EpAddress; from: EpAddress; parcel: EpParcel; reference?: string }) =>
      call<EpShipment>("POST", "/shipments", {
        shipment: {
          to_address: input.to,
          from_address: input.from,
          parcel: input.parcel,
          reference: input.reference,
          options: { label_format: "PDF", label_size: "4x6" },
        },
      }),
    buy: (shipmentId: string, rateId: string) => call<EpShipment>("POST", `/shipments/${encodeURIComponent(shipmentId)}/buy`, { rate: { id: rateId } }),
    refund: (shipmentId: string) => call<EpShipment>("POST", `/shipments/${encodeURIComponent(shipmentId)}/refund`),
    createWebhook: (url: string, secret: string) => call<{ id: string }>("POST", "/webhooks", { webhook: { url, webhook_secret: secret } }),
    deleteWebhook: (id: string) => call<unknown>("DELETE", `/webhooks/${encodeURIComponent(id)}`),
  };
}

/** The label file to print: the PDF when EasyPost made one, else the image. */
export function labelFile(s: EpShipment): string | null {
  return s.postage_label?.label_pdf_url ?? s.postage_label?.label_url ?? null;
}

/**
 * EasyPost signs each webhook call: X-Hmac-Signature is "hmac-sha256-hex=" and
 * the hex HMAC-SHA256 of the raw body, keyed with the webhook secret in
 * Unicode NFKD form.
 */
export function easypostSignature(body: string, secret: string) {
  return `hmac-sha256-hex=${createHmac("sha256", secret.normalize("NFKD")).update(body).digest("hex")}`;
}

export function verifyEasypostSignature(header: string | null, body: string, secret: string | undefined | null): boolean {
  if (!header || !secret) return false;
  return sameText(header, easypostSignature(body, secret));
}

/** EasyPost wants two-letter country codes; companies type the name. */
export function countryCode(country: string | null | undefined): string {
  const c = (country ?? "").trim();
  if (!c) return "US";
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  const known: Record<string, string> = {
    usa: "US",
    "united states": "US",
    "united states of america": "US",
    us: "US",
    canada: "CA",
    mexico: "MX",
    "united kingdom": "GB",
    uk: "GB",
    "great britain": "GB",
    australia: "AU",
    germany: "DE",
    france: "FR",
  };
  return known[c.toLowerCase().replace(/\./g, "")] ?? c;
}

/** Plain words for EasyPost's tracking statuses. */
export const TRACKING_WORDS: Record<string, string> = {
  pre_transit: "Label made, not picked up yet",
  in_transit: "On its way",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  available_for_pickup: "Waiting for pickup",
  return_to_sender: "Coming back to us",
  failure: "Delivery failed",
  cancelled: "Cancelled",
  error: "Tracking error",
  unknown: "No scan yet",
};
