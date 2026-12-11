import type { DbOrTx } from "@/lib/db";
import { createWorkOrdersForOrder } from "@/modules/production/service";
import { SalesError } from "./errors";
import { acceptQuote, confirmOrder } from "./service";

type Actor = { orgId: string; userId: string };

/**
 * Won it: the quote becomes the order (and any part it names that is not in
 * Items yet becomes the part), the order is confirmed with its credit check,
 * and each made part gets its work order. A credit hold leaves the order a
 * draft with the reason on it and no jobs yet; `held` says why.
 */
export async function winQuote(db: DbOrTx, actor: Actor, quoteId: string, input: { customerPo?: string | null; qtys?: Record<string, number> } = {}) {
  const order = await acceptQuote(db, actor, quoteId, input.customerPo ?? null, { qtys: input.qtys });
  try {
    await confirmOrder(db, actor, order.id);
  } catch (e) {
    if (e instanceof SalesError) return { order, jobs: [], held: e.message };
    throw e;
  }
  const jobs = await createWorkOrdersForOrder(db, actor, order.id);
  return { order, jobs, held: null as string | null };
}
