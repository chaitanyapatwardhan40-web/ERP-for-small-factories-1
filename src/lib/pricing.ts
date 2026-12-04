/**
 * The one place the price lives. Change the number here and the pricing
 * page, the sign-in page and the help screen follow.
 */
export const PRICING = {
  /** Flat monthly price for a company, every user, every module and mode. */
  monthly: Number(process.env.NEXT_PUBLIC_PRICE_MONTHLY ?? 349),
  currency: "USD",
  trialDays: 30,
  /** What the price includes; the "never extra" list is the sales promise. */
  includes: [
    "Unlimited users; people on the floor, in the warehouse or in the field cost nothing",
    "Every module: sell, make, buy and stock, ship and bill, books, quality, people and machines, CRM",
    "Every mode: make, stock and ship, serve, sell online",
    "The assistant, with no outside service and no add-on fee",
    "Migration help: we load your QuickBooks, Sage or spreadsheet exports with you",
    "Updates, applied for you; you never run an upgrade",
    "Support from a person who has run a business like yours, within one business day",
  ],
  neverExtra: ["Users or seats", "Modules or modes", "Support", "The assistant", "Data export", "Upgrades", "Setup or implementation"],
  dataPromise: [
    "Your data is yours. Export everything your company holds, every table as CSV and JSON, in one click, any time.",
    "Cancel any month. On cancellation you get a final export and a copy of your database on request.",
    "Deletion on request: ask and the company's data is erased, with written confirmation.",
    "Backups: nightly, kept 30 days, restore tested each quarter. Your data lives in a managed PostgreSQL database in the United States.",
  ],
  guarantee: "Go-live guarantee: if your company is not running on Kitwise within 30 days of signing up, the first three months are free.",
} as const;

export const SUPPORT = {
  email: process.env.SUPPORT_EMAIL ?? "support@kitwise.example",
  promise: "A person answers within one business day, Monday to Friday.",
} as const;

export function fmtPrice(n: number = PRICING.monthly) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: PRICING.currency, maximumFractionDigits: 0 }).format(n);
}
