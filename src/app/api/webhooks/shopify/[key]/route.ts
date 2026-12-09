import { getDb } from "@/lib/db";
import { later } from "@/lib/later";
import { integrationByHookKey } from "@/modules/integrations/service";
import { receiveShopifyOrder, syncShopifyStock, verifyShopifySignature, type ShopifyOrder } from "@/modules/webshop/shopify";
import { fenced } from "@/lib/db/fence";

export const dynamic = "force-dynamic";

/**
 * Shopify calls here with each new order. The address carries a random key
 * that says which company; X-Shopify-Hmac-Sha256 proves it was Shopify. The
 * same order is never made twice, however often Shopify retries.
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const body = await req.text();
  const db = await getDb();
  const conn = await integrationByHookKey(db, "shopify", key);
  if (!conn) return new Response("Unknown address", { status: 404 });
  if (!verifyShopifySignature(req.headers.get("x-shopify-hmac-sha256"), body, conn.secrets?.clientSecret)) return new Response("Bad signature", { status: 401 });
  const topic = req.headers.get("x-shopify-topic") ?? "";
  if (topic !== "orders/create") return Response.json({ ok: true, skipped: topic });
  let order: ShopifyOrder;
  try {
    order = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const eventId = req.headers.get("x-shopify-event-id") ?? req.headers.get("x-shopify-webhook-id") ?? `order:${order.id}`;
  try {
    // Under the database fence: the order can only land in the company the address belongs to.
    const r = await fenced(db, conn.orgId, (tx) => receiveShopifyOrder(tx, conn.orgId, order, eventId));
    if ("order" in r && r.order && "itemIds" in r && r.itemIds?.length) {
      const itemIds = r.itemIds;
      later(async () => {
        await syncShopifyStock(await getDb(), conn.orgId, { itemIds });
      });
    }
    return Response.json({ ok: true, order: "order" in r && r.order ? r.order.number : null, duplicate: "duplicate" in r ? r.duplicate : false });
  } catch (e) {
    // A 500 makes Shopify try again later, which is what a passing problem needs.
    return new Response(e instanceof Error ? e.message : "Failed", { status: 500 });
  }
}
