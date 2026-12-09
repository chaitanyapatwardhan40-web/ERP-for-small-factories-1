"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { items, orgs } from "@/lib/db/schema";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { bool, formObject, optDate, optStr, pickAddress, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { newOrderPageKey, orderPageOrg, placeWebOrder } from "./service";
import { connectShopify, disconnectShopify, matchShopifyProducts, syncShopifyStock, type ShopifyConfig } from "./shopify";
import { getIntegration, patchIntegrationConfig } from "@/modules/integrations/service";
import { forgetShop } from "@/modules/api/hooks";
import { fenced } from "@/lib/db/fence";
import { accessFor } from "@/modules/billing/access";

const some = (k: number, one: string) => `${k} ${k === 1 ? one : `${one}s`}`;

export async function placeWebOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const raw = formObject(formData);
  // Bots fill every field; people never see this one.
  if (String(raw.website ?? "").trim()) return { ok: "Thank you." };
  return withFormErrors(async () => {
    const head = z
      .object({ key: reqStr, nonce: reqStr, email: z.string().trim().email("Give your email so we can confirm the order"), name: optStr, company: optStr, phone: optStr, customerPo: optStr, neededBy: optDate, notes: optStr })
      .parse(raw);
    const lines = Object.entries(raw)
      .filter(([k, v]) => k.startsWith("qty.") && Number(v) > 0)
      .map(([k, v]) => ({ itemId: k.slice(4), qty: Number(v) }));
    const db = await getDb();
    const org = await orderPageOrg(db, head.key);
    if (!org || (await accessFor(db, org.id, org.settings)).state === "locked") return { error: "This order page is not taking orders." };
    const r = await fenced(db, org.id, (tx) =>
      placeWebOrder(tx, head.key, { email: head.email, name: head.name, company: head.company, phone: head.phone, address: pickAddress(raw, "ship"), customerPo: head.customerPo, neededBy: head.neededBy, notes: head.notes, lines, nonce: head.nonce }),
    );
    redirect(`/order/${head.key}?placed=${encodeURIComponent(r.order.number)}`);
  });
}

export async function saveOrderPageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ enabled: bool.optional(), showStock: bool.optional(), intro: optStr, newKey: bool.optional() }).parse(formObject(formData));
    const products = formData.getAll("product").map(String);
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    const page = org.settings.orderPage ?? {};
    const key = !page.key || input.newKey ? newOrderPageKey() : page.key;
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, orderPage: { enabled: !!input.enabled, key, intro: input.intro?.slice(0, 600) ?? "", showStock: !!input.showStock } }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    if (formData.has("products")) {
      await db.update(items).set({ soldOnline: false, updatedAt: new Date() }).where(and(eq(items.orgId, ctx.orgId), eq(items.soldOnline, true)));
      if (products.length) await db.update(items).set({ soldOnline: true, updatedAt: new Date() }).where(and(eq(items.orgId, ctx.orgId), inArray(items.id, products)));
    }
    revalidatePath("/settings/connections");
    return { ok: input.enabled ? `The order page is on, with ${some(products.length, "product")}.` : "The order page is off." };
  });
}

export async function connectShopifyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ shop: reqStr, clientId: optStr, clientSecret: reqStr, accessToken: optStr }).parse(formObject(formData));
    const db = await getDb();
    const r = await connectShopify(db, ctx, input);
    forgetShop(ctx.orgId);
    const sync = await syncShopifyStock(db, ctx.orgId);
    revalidatePath("/settings/connections");
    const note = r.conn?.config.webhookNote;
    return { ok: `Connected to ${r.conn?.config.shopName ?? input.shop}: ${some(r.matched, "product")} matched by SKU, ${some(sync.sent, "stock level")} sent.${note ? ` ${note}` : ""}` };
  });
}

export async function disconnectShopifyAction() {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await disconnectShopify(db, ctx);
  forgetShop(ctx.orgId);
  revalidatePath("/settings/connections");
}

export async function syncShopifyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const { locationId, rematch } = z.object({ locationId: optStr, rematch: bool.optional() }).parse(formObject(formData));
    const db = await getDb();
    const conn = await getIntegration<ShopifyConfig>(db, ctx.orgId, "shopify");
    if (!conn) return { error: "Shopify is not connected." };
    if (locationId && conn.config.locations?.some((l) => l.id === locationId)) await patchIntegrationConfig(db, ctx.orgId, "shopify", { locationId });
    const m = rematch ? await matchShopifyProducts(db, ctx) : null;
    forgetShop(ctx.orgId);
    const r = await syncShopifyStock(db, ctx.orgId);
    revalidatePath("/settings/connections");
    return { ok: `${m ? `${some(m.matched, "product")} matched. ` : ""}${some(r.sent, "stock level")} sent, ${r.unchanged} already right${r.skipped ? `, ${r.skipped} not stocked at that location` : ""}.${r.note && !r.skipped ? ` ${r.note}` : ""}` };
  });
}
