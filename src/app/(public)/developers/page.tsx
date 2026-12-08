import { appUrl } from "@/lib/env";

export const metadata = { title: "Kitwise API" };

const Code = ({ children }: { children: string }) => <pre className="overflow-x-auto rounded border border-line bg-white p-3 font-mono text-xs leading-relaxed text-ink">{children}</pre>;

const ENDPOINTS: [string, string, string][] = [
  ["GET", "/customers", "List customers; ?q= name or code, ?email="],
  ["POST", "/customers", "Add a customer (409 if the email is on file)"],
  ["GET", "/customers/{id}", "One customer"],
  ["PATCH", "/customers/{id}", "Change name, email, phone, terms, addresses, active"],
  ["GET", "/items", "Products with on hand and available; ?sku=, ?q=, ?sold_online=true"],
  ["GET", "/items/{id}", "One product"],
  ["GET", "/stock", "On hand and available for each product; ?sku="],
  ["GET", "/orders", "Sales orders; ?status=, ?customer_id=, ?external_ref="],
  ["POST", "/orders", "Place an order: a draft, or confirmed with \"confirm\": true"],
  ["GET", "/orders/{id}", "One order with its lines"],
  ["POST", "/orders/{id}/confirm", "Confirm a draft (credit checks apply)"],
  ["GET", "/shipments", "Shipments with carrier and tracking; ?order_id=, ?status="],
  ["GET", "/shipments/{id}", "One shipment"],
  ["GET", "/invoices", "Invoices with what is open; ?customer_id=, ?status="],
  ["GET", "/invoices/{id}", "One invoice"],
  ["GET", "/purchase-orders", "Purchase orders; ?status="],
  ["GET", "/purchase-orders/{id}", "One purchase order"],
];

/** How another system talks to a Kitwise company: keys, calls, webhooks. Public, so a developer can read it before being given a key. */
export default function DevelopersPage() {
  const base = `${appUrl()}/api/v1`;
  return (
    <article className="mx-auto max-w-3xl space-y-8 text-sm leading-relaxed">
      <header>
        <h1 className="text-2xl font-semibold">The Kitwise API</h1>
        <p className="mt-2 text-ink-2">
          One company&apos;s customers, products and stock, orders, shipments, invoices and purchase orders, over HTTPS with JSON. Orders placed here go through the same checks as the ones typed in: credit limits, prices
          from the price list, the books.
        </p>
      </header>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Keys</h2>
        <p>
          The company&apos;s owner makes a key in Kitwise under Settings, API and webhooks, read only or read and write, and gives it to you. Send it with every call. Keys start <code>kw_live_</code>. A practice copy of the
          company (Settings, Practice workspace) is the sandbox: its keys start <code>kw_test_</code> and see only the copy, which can be reset at any time.
        </p>
        <Code>{`curl ${base}/stock?sku=KIT-FRAME-MOUNT \\
  -H "Authorization: Bearer kw_live_..."`}</Code>
        <p>
          Each key may make 120 calls a minute; the 121st answers <code>429</code> with <code>Retry-After: 60</code>. Every call is logged where the owner can see it.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Calls</h2>
        <p>
          Base address <code>{base}</code>. Descriptions for Postman and code generators: <a href={`${base}/openapi.json`} className="text-brand hover:underline">openapi.json</a>.
        </p>
        <table className="data rounded border border-line bg-white">
          <tbody>
            {ENDPOINTS.map(([m, p, what]) => (
              <tr key={`${m} ${p}`}>
                <td className="w-16 font-mono text-xs">{m}</td>
                <td className="font-mono text-xs">{p}</td>
                <td className="text-ink-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Lists come oldest first, 50 at a time (<code>limit</code> up to 100). When <code>has_more</code> is true, ask again with <code>cursor</code> set to <code>next_cursor</code>. <code>updated_since</code> (ISO 8601) returns
          only what changed since then, for keeping a copy in step.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Placing an order</h2>
        <p>
          Name the customer by <code>customer_id</code>, or give <code>customer</code> with an email: the customer with that email is used, or added. Name products by <code>item_id</code> or <code>sku</code>. A price left out comes
          from the customer&apos;s price list. Give your own id as <code>external_ref</code>: sending the same one again answers with the first order instead of making a second.
        </p>
        <Code>{`curl ${base}/orders \\
  -H "Authorization: Bearer kw_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "customer": { "email": "buyer@helix.example", "company": "Helix Medical" },
    "customer_po": "4512",
    "external_ref": "shop-10442",
    "lines": [ { "sku": "KIT-CTRL-UPGRADE", "qty": 5 } ]
  }'`}</Code>
        <p>
          The answer is the order, <code>201</code> when made and <code>200</code> when it already existed. It stays a draft for the office to confirm unless the body says <code>&quot;confirm&quot;: true</code>; if a credit check stops
          that, the order is still made and the answer carries a <code>warning</code>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Errors</h2>
        <Code>{`{ "error": { "code": "unknown_item", "message": "Line 1: no item with that sku." } }`}</Code>
        <p>
          <code>401</code> no or bad key, <code>403</code> a read-only key writing, <code>404</code> no such record, <code>409</code> it exists already, <code>415</code> the body is not JSON, <code>422</code> refused (the message says why:
          a customer on credit hold, a locked month), <code>429</code> too many calls. Nothing is changed when the answer is an error.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Webhooks</h2>
        <p>
          The owner adds an address under Settings, API and webhooks and picks the events. Each is sent as it happens, as a POST with the record in the same shape the API returns:
        </p>
        <ul className="list-disc space-y-0.5 pl-5">
          <li>
            <code>order.confirmed</code>, <code>shipment.shipped</code>, <code>invoice.created</code>, <code>receipt.created</code> (goods received on a purchase order), <code>payment.received</code>
          </li>
        </ul>
        <Code>{`POST https://your-system.example/kitwise
Kitwise-Event-Type: shipment.shipped
Kitwise-Event-Id: 6f1c...
Kitwise-Signature: t=1796745600,v1=5b2e...

{ "id": "6f1c...", "type": "shipment.shipped", "created_at": "2026-12-08T15:04:05Z",
  "data": { "object": "shipment", "number": "SH-00031", "tracking": "1Z...", ... } }`}</Code>
        <p>
          Check the signature before trusting the body: HMAC-SHA256 of the timestamp, a dot and the raw body, keyed with the address&apos;s secret (shown once when it was added), compared with <code>v1</code>. Refuse a timestamp
          more than five minutes old.
        </p>
        <Code>{`import { createHmac, timingSafeEqual } from "node:crypto";

function fromKitwise(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const want = createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex");
  return want.length === v1.length && timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}`}</Code>
        <p>
          Answer <code>2xx</code> within ten seconds. Anything else is tried again after 1, 5 and 30 minutes, then 2, 6, 12 and 24 hours, and then given up. The same event can arrive twice; <code>Kitwise-Event-Id</code> tells you.
          The owner can send a test from the settings page.
        </p>
      </section>
    </article>
  );
}
