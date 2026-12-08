"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { createApiKey, revokeApiKey } from "./keys";
import { createEndpoint, deleteEndpoint, sendTestEvent, setEndpointActive } from "./webhooks";

export async function createApiKeyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ name: reqStr, access: z.enum(["read", "write"]).default("write") }).parse(formObject(formData));
    const db = await getDb();
    const { key } = await createApiKey(db, ctx, input);
    revalidatePath("/settings/api");
    return { ok: `Copy the key now; it is not shown again: ${key}` };
  });
}

export async function revokeApiKeyAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await revokeApiKey(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath("/settings/api");
}

export async function createEndpointAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ url: reqStr, description: optStr }).parse(formObject(formData));
    const db = await getDb();
    const { secret } = await createEndpoint(db, ctx, { ...input, events: formData.getAll("event").map(String) });
    revalidatePath("/settings/api");
    return { ok: `Added. Its signing secret, shown once: ${secret}` };
  });
}

export async function endpointAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const { id, op } = z.object({ id: reqStr, op: z.enum(["test", "off", "on", "delete"]) }).parse(formObject(formData));
    const db = await getDb();
    let ok = "";
    if (op === "test") {
      const r = await sendTestEvent(db, ctx, id);
      ok = r.delivered ? "The test arrived: your endpoint answered 2xx." : "The test did not arrive; see the delivery below for what came back.";
    } else if (op === "delete") {
      await deleteEndpoint(db, ctx, id);
      ok = "Endpoint removed.";
    } else {
      await setEndpointActive(db, ctx, id, op === "on");
      ok = op === "on" ? "Switched on." : "Switched off: events are not sent to it.";
    }
    revalidatePath("/settings/api");
    return { ok };
  });
}
