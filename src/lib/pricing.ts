/**
 * The one place the price lives. Change the number here and the pricing
 * page, the sign-in page and the help screen follow.
 */
export const PRICING = {
  /** The working figure; each version can have its own price (src/lib/editions.ts). */
  monthly: Number(process.env.NEXT_PUBLIC_PRICE_MONTHLY ?? 349),
  currency: "USD",
  trialDays: 30,
  /** What every version includes; the "never extra" list is the sales promise. */
  includes: [
    "Unlimited users; people on the floor, in the warehouse or in the field cost nothing",
    "Everything in your version: the screens for what you do, plus customers, quotes, invoices, payments, vendors, the books, CRM, people and documents",
    "The assistant, and vendors' bills and customers' POs read for you to check, with no add-on fee",
    "Migration help: we load your QuickBooks, Sage or spreadsheet exports with you",
    "Updates, applied for you; you never run an upgrade",
    "Support from a person who has run a business like yours, within one business day",
  ],
  neverExtra: ["Users or seats", "Features inside your version", "Support", "The assistant and document reading", "Data export", "Upgrades", "Setup or implementation"],
  dataPromise: [
    "Your data is yours. Export everything your company holds, every table as CSV and JSON, in one click, any time, even after a trial ends.",
    "Cancel any month. On cancellation you get a final export and a copy of your database on request.",
    "Deletion on request: ask and the company's data is erased, with written confirmation.",
    "Backups: nightly, encrypted, kept 30 days, restore tested each quarter. Where your data lives and who can see it is on the trust page.",
  ],
  guarantee: "Go-live guarantee: if your company is not running on Kitwise within 30 days of signing up, the first three months are free. It is applied on its own.",
} as const;

export const SUPPORT = {
  email: process.env.SUPPORT_EMAIL ?? "support@kitwise.example",
  promise: "A person answers within one business day, Monday to Friday.",
} as const;

export function fmtPrice(n: number = PRICING.monthly) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: PRICING.currency, maximumFractionDigits: 0 }).format(n);
}
