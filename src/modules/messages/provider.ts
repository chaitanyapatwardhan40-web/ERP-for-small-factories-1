import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Email leaves through one provider, Resend, over its HTTP API: one key in the
 * environment and nothing else. No key means messages are kept but not sent.
 */
export type OutboundEmail = {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
};

export type Sender = (mail: OutboundEmail) => Promise<{ id: string }>;

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

/** The provider, or null when no key is set. `fetchFn` is for tests. */
export function resendSender(fetchFn: typeof fetch = fetch): Sender | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  return async (mail) => {
    const res = await fetchFn(`${(process.env.RESEND_API_BASE ?? "https://api.resend.com").replace(/\/$/, "")}/emails`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: mail.from,
        to: mail.to,
        cc: mail.cc?.length ? mail.cc : undefined,
        reply_to: mail.replyTo,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      name?: string;
    };
    if (!res.ok || !data.id) throw new Error(data.message ?? `Email provider answered ${res.status}`);
    return { id: data.id };
  };
}

/**
 * Resend signs webhooks the Svix way: HMAC-SHA256 over "id.timestamp.body"
 * with the secret after "whsec_", base64, in the svix-signature header as
 * "v1,<sig>" (several, space separated, during a key rotation).
 */
export function verifyResendSignature(
  headers: {
    id: string | null;
    timestamp: string | null;
    signature: string | null;
  },
  body: string,
  secret = process.env.RESEND_WEBHOOK_SECRET,
): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false;
  const age = Math.abs(Date.now() / 1000 - Number(headers.timestamp));
  if (!Number.isFinite(age) || age > 5 * 60) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${headers.id}.${headers.timestamp}.${body}`).digest();
  return headers.signature.split(" ").some((part) => {
    const sig = part.split(",")[1];
    if (!sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The provider's event names, as the message status they mean. */
export function statusForEvent(type: string): "sent" | "delivered" | "opened" | "bounced" | "failed" | null {
  switch (type) {
    case "email.sent":
      return "sent";
    case "email.delivered":
      return "delivered";
    case "email.opened":
      return "opened";
    case "email.bounced":
    case "email.complained":
      return "bounced";
    case "email.delivery_delayed":
      return null;
    default:
      return null;
  }
}
