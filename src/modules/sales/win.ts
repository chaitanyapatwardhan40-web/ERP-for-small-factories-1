import type { DbOrTx } from "@/lib/db";
import { createWorkOrdersForOrder } from "@/modules/production/service";
import { SalesError } from "./errors";
import { acceptQuote, confirmOrder, promiseOrder } from "./service";
import { workingDayOnOrAfter } from "@/lib/schedule";
import { orgModes } from "@/modules/platform/service";
import { calendarFor, orderShipDates } from "@/modules/schedule/service";

type Actor = { orgId: string; userId: string };

/**
 * Won it: the quote becomes the order (and any part it names that is not in
 * Items yet becomes the part), the order is confirmed with its credit check,
 * and each made part gets its work order. A credit hold leaves the order a
 * draft with the reason on it and no jobs yet; `held` says why.
 *
 * With no promise date given, a shop that makes things is promised the lead
 * time quoted (on a day the shop works), or the day the load allows when that
 * is later, at the quantities won. The jobs are due that day.
 */
export async function winQuote(db: DbOrTx, actor: Actor, quoteId: string, input: { customerPo?: string | null; qtys?: Record<string, number>; promisedDate?: string | null } = {}) {
  const order = await acceptQuote(db, actor, quoteId, input.customerPo ?? null, { qtys: input.qtys, promisedDate: input.promisedDate });
  if (!input.promisedDate && order.promisedDate && (await orgModes(db, actor.orgId)).make) {
    const [d, calendar] = await Promise.all([orderShipDates(db, actor.orgId, order.id), calendarFor(db, actor.orgId)]);
    const quoted = workingDayOnOrAfter(calendar, order.promisedDate);
    const promise = d.shipOn && d.shipOn > quoted ? d.shipOn : quoted;
    if (promise !== order.promisedDate) {
      await promiseOrder(db, actor, order.id, promise);
      order.promisedDate = promise;
    }
  }
  try {
    await confirmOrder(db, actor, order.id);
  } catch (e) {
    if (e instanceof SalesError) return { order, jobs: [], held: e.message };
    throw e;
  }
  const jobs = await createWorkOrdersForOrder(db, actor, order.id);
  return { order, jobs, held: null as string | null };
}
