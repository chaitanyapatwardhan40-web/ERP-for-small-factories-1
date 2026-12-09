import { describe, expect, it } from "vitest";
import { parseSummary, periodRange, specOf } from "./summary-spec";

/** Checkpoint 8: number questions in words, read without a model. */
const asOf = "2026-12-09";

describe("number questions in words", () => {
  it("reads a measure, a breakdown and a period", () => {
    expect(parseSummary("sales by customer this quarter", asOf)).toEqual({ measure: "sales", by: "customer", period: "this_quarter" });
    expect(parseSummary("Purchases by vendor last year?", asOf)).toEqual({ measure: "purchases", by: "vendor", period: "last_year" });
    expect(parseSummary("hours by project in November", asOf)).toEqual({ measure: "hours", by: "project", period: "2026-11" });
    expect(parseSummary("orders by rep in Q3", asOf)).toEqual({ measure: "orders", by: "rep", period: "2026-q3" });
    expect(parseSummary("sales in 2025 by month", asOf)).toEqual({ measure: "sales", by: "month", period: "2025" });
    expect(parseSummary("payments received by customer last 90 days", asOf)).toEqual({ measure: "payments", by: "customer", period: "last_90_days" });
    expect(parseSummary("hours per person this week", asOf)).toEqual({ measure: "hours", by: "person", period: "this_week" });
  });

  it("fills in what a short question leaves out", () => {
    expect(parseSummary("top customers", asOf)).toEqual({ measure: "sales", by: "customer", period: "this_year" });
    expect(parseSummary("top vendors", asOf)).toEqual({ measure: "purchases", by: "vendor", period: "this_year" });
    expect(parseSummary("monthly sales", asOf)).toEqual({ measure: "sales", by: "month", period: "last_12_months" });
    expect(parseSummary("how much did we sell last month", asOf)).toEqual({ measure: "sales", by: "week", period: "last_month" });
    expect(parseSummary("Q4 sales", asOf)).toEqual({ measure: "sales", by: "month", period: "2026-q4" });
    // A quarter or month still ahead this year means last year's.
    expect(parseSummary("sales in March", "2026-02-10")).toEqual({ measure: "sales", by: "week", period: "2025-03" });
  });

  it("says what a measure can be broken down by, and leaves other requests alone", () => {
    expect(parseSummary("payments by product", asOf)).toEqual({ problem: "Payments received can be broken down by customer, month or week." });
    for (const q of ["late orders", "open orders by customer", "who owes us", "bills due", "stock SA-BRACKET-L", "receive PO-00012", "sales", "orders", "make 10 KIT-100"]) expect(parseSummary(q, asOf)).toBeNull();
  });

  it("knows the dates of each period", () => {
    expect(periodRange("this_quarter", asOf)).toMatchObject({ from: "2026-10-01", to: "2026-12-31" });
    expect(periodRange("last_quarter", asOf)).toMatchObject({ from: "2026-07-01", to: "2026-09-30" });
    expect(periodRange("this_week", asOf)).toMatchObject({ from: "2026-12-07", to: "2026-12-13" });
    expect(periodRange("last_month", "2026-01-15")).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodRange("last_12_months", asOf)).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
    expect(periodRange("2026-q1", asOf)).toMatchObject({ from: "2026-01-01", to: "2026-03-31", words: "Q1 2026 (Jan 1 to Mar 31, 2026)" });
    expect(periodRange("2024-02", asOf)).toMatchObject({ from: "2024-02-01", to: "2024-02-29" });
    expect(periodRange("this_quarter", asOf).words).toBe("this quarter (Oct 1 to Dec 31, 2026)");
  });

  it("checks a saved view's spec", () => {
    expect(specOf({ measure: "sales", by: "customer", period: "this_year" })).toEqual({ measure: "sales", by: "customer", period: "this_year" });
    expect(specOf({ measure: "payments", by: "item", period: "this_year" })).toBeNull();
    expect(specOf({ measure: "sales", by: "customer", period: "someday" })).toBeNull();
  });
});
