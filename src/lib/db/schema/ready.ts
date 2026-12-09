import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, money, ts } from "./_shared";
import { orgs, users } from "./platform";

/**
 * Ready to sell: what a company pays for and how, the sign-in guard rails,
 * and the running of the service (uptime, incidents, backups).
 */

export const EDITION_IDS = ["trade", "make", "services", "counter", "everything"] as const;
export const BILLING_STATUSES = ["trialing", "active", "past_due", "canceled", "manual"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

/** One row per company: its version, the trial, the Stripe subscription or an arrangement made outside Kitwise. */
export const billing = pgTable(
  "billing",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    edition: text("edition", { enum: EDITION_IDS }).notNull(),
    status: text("status", { enum: BILLING_STATUSES }).notNull().default("trialing"),
    trialEndsAt: ts("trial_ends_at").notNull(),
    /** Paid up to; after a cancellation the company stays open until then. */
    currentPeriodEnd: ts("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    pastDueSince: ts("past_due_since"),
    /** Paid outside Kitwise (an invoice from the operator): open until this day, or with no end. */
    manualUntil: date("manual_until"),
    /** Free months given by the operator: open until this day whatever else is true. */
    compUntil: date("comp_until"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    priceMonthly: money("price_monthly"),
    /** The first invoice from a shipment or a project, or the first day of sales: running on Kitwise. */
    goLiveAt: ts("go_live_at"),
    /** When the go-live guarantee's three free months were applied. */
    guaranteeAt: ts("guarantee_at"),
    /** When the owners were told the trial ends in a few days, and that the company went read-only; once each. */
    trialMailAt: ts("trial_mail_at"),
    lockedMailAt: ts("locked_mail_at"),
    note: text("note"),
  },
  (t) => [uniqueIndex("billing_org").on(t.orgId), uniqueIndex("billing_subscription").on(t.stripeSubscriptionId)],
);

/** Failed (and some good) sign-in attempts by email, person or address, for the limits on guessing. */
export const authAttempts = pgTable(
  "auth_attempts",
  {
    ...base,
    key: text("key").notNull(),
    ok: boolean("ok").notNull().default(false),
  },
  (t) => [index("auth_attempts_key").on(t.key, t.createdAt)],
);

/** A link to set a new password: the hash of the token, an hour to use it, once. */
export const passwordResets = pgTable(
  "password_resets",
  {
    ...base,
    tokenHash: text("token_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
  },
  (t) => [uniqueIndex("password_resets_token").on(t.tokenHash)],
);

/** One row per minute the service answered a check (from an uptime monitor or the morning job). */
export const statusChecks = pgTable(
  "status_checks",
  {
    ...base,
    minute: ts("minute").notNull(),
    ok: boolean("ok").notNull(),
    ms: integer("ms"),
    source: text("source"),
  },
  (t) => [uniqueIndex("status_checks_minute").on(t.minute)],
);

export const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;

/** Incidents the operator writes for the public status page. */
export const statusIncidents = pgTable("status_incidents", {
  ...base,
  title: text("title").notNull(),
  impact: text("impact", { enum: ["minor", "major"] })
    .notNull()
    .default("minor"),
  status: text("status", { enum: INCIDENT_STATUSES }).notNull().default("investigating"),
  updates: jsonb("updates").$type<{ at: string; status: string; text: string }[]>().notNull().default([]),
  startedAt: ts("started_at").notNull(),
  resolvedAt: ts("resolved_at"),
});

/** Nightly backups: where the encrypted file went, how big, and the last time one was restored to prove it works. */
export const backups = pgTable("backups", {
  ...base,
  pathname: text("pathname"),
  bytes: integer("bytes"),
  tables: integer("tables"),
  rows: integer("rows"),
  sha256: text("sha256"),
  ok: boolean("ok").notNull().default(false),
  error: text("error"),
  restoredAt: ts("restored_at"),
  restoreMs: integer("restore_ms"),
  restoreOk: boolean("restore_ok"),
  restoreNote: text("restore_note"),
});
