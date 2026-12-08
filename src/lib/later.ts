import { after } from "next/server";

/**
 * Work to do once the answer has gone back: sending webhooks, sending stock
 * levels to a web shop. Outside a request (tests, scripts) there is no
 * "after", so nothing is scheduled; those callers run the work themselves.
 */
export function later(task: () => Promise<unknown>) {
  try {
    after(async () => {
      try {
        await task();
      } catch (e) {
        console.error("Work after the request failed:", e);
      }
    });
  } catch {
    // Not inside a request.
  }
}
