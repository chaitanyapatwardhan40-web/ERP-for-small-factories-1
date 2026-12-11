import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  index,
} from "drizzle-orm/pg-core";
import { base, ts } from "./_shared";

export const ROLES = ["owner", "office", "shop", "accountant", "readonly"] as const;
export type Role = (typeof ROLES)[number];

/** A tenant: one factory. Every business row carries org_id. */
export const orgs = pgTable("orgs", {
  ...base,
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** currency, fiscal year start month, default terms, tax rate... */
  settings: jsonb("settings").$type<OrgSettings>().notNull().default({}),
});

export type CompanyInfo = {
  legalName?: string;
  address?: { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string };
  phone?: string;
  email?: string;
  website?: string;
  taxId?: string;
};

export type OrgSettings = {
  currency?: string;
  fiscalYearStartMonth?: number;
  defaultTermsDays?: number;
  defaultTaxRatePct?: number;
  overheadPct?: number;
  defaultMarginPct?: number;
  timezone?: string;
  /** Percent over the ordered quantity a receipt may exceed (0 = exact). */
  overReceiptPct?: number;
  company?: CompanyInfo;
  /** Standard text printed on documents. */
  documents?: { quoteTerms?: string; poTerms?: string; invoiceTerms?: string; invoiceFooter?: string };
  /** Per-document number prefixes, e.g. { order: "SO", invoice: "INV" }. */
  numbering?: Record<string, string>;
  /** Which parts of the system this company uses; see src/lib/modes.ts. */
  modes?: { make?: boolean; stock?: boolean; serve?: boolean; sellOnline?: boolean };
  /** What the company said it does at sign-up (src/lib/modes.ts BusinessType). */
  businessType?: "machining" | "fabrication" | "molding" | "assembly" | "other" | "manufacturer" | "wholesaler" | "services" | "online";
  /** What sign-up set up for the kind of shop: how many work centers it made (src/lib/shops.ts). */
  shop?: { workCenters?: number };
  /** Sample companies only: the day their data was generated; see src/lib/db/demo-clock.ts. */
  demoBuiltOn?: string;
  /** Sample companies on a shared database: the day they were last put back as built; see src/lib/db/sample-image.ts. */
  demoResetOn?: string;
  /** Sample companies on a shared database: which build of the image they came from, so a new one is put back at once. */
  demoImage?: string;
  /** Set on a practice workspace: the company it is a copy of. */
  practiceOf?: string;
  /** The setup checklist on Today: hidden once the owner closes it. */
  setup?: { dismissed?: boolean };
  /** Who documents go out as. The provider key lives in the environment, never here. */
  email?: { fromName?: string; fromEmail?: string; replyTo?: string };
  /** The Monday digest: where it goes; off when empty. */
  digest?: { to?: string };
  /** The public order page: its address is /order/<key>. */
  orderPage?: { enabled?: boolean; key?: string; intro?: string; showStock?: boolean };
  /** The customer portal: customers sign in with a link sent to their email. */
  portal?: { enabled?: boolean };
  /** The accountant's export: their software, monthly summary or every entry, and our accounts named as theirs. */
  accountantExport?: { format?: "qbo" | "xero"; detail?: boolean; xeroTaxRate?: string; map?: Record<string, string> };
  /** Labels: the box most shipments go in, in inches, and whether the label's cost is added to the invoice. */
  labels?: { box?: { length: number; width: number; height: number }; chargeCustomer?: boolean };
  /** The version the company pays for: which parts it may switch on (src/lib/editions.ts). Mirrors billing.edition. */
  edition?: "make" | "trade" | "services" | "everything";
  /** Sign-in rules the owner sets for everyone in the company. */
  security?: { requireTwoFactor?: boolean };
  /** The days the shop works: weekdays (0 Sunday to 6 Saturday; Monday to Friday when not set) and days off. The schedule counts in these (src/lib/schedule.ts). */
  calendar?: { days?: number[]; closed?: string[] };
};

export const users = pgTable("users", {
  ...base,
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordChangedAt: ts("password_changed_at"),
  /** Two-factor sign-in: the authenticator secret, sealed; set but not enabled while it is being confirmed. */
  totpSecretSealed: text("totp_secret_sealed"),
  totpEnabledAt: ts("totp_enabled_at"),
  /** The last 30-second step a code was accepted for, so a code works once. */
  totpLastStep: integer("totp_last_step"),
  /** SHA-256 of the unused recovery codes. */
  recoveryHashes: jsonb("recovery_hashes").$type<string[]>().notNull().default([]),
});

export const memberships = pgTable(
  "memberships",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ROLES }).notNull().default("office"),
  },
  (t) => [uniqueIndex("memberships_org_user").on(t.orgId, t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    ...base,
    tokenHash: text("token_hash").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The org the user is currently working in. */
    orgId: uuid("org_id").references(() => orgs.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at").notNull(),
    /** Where the sign-in came from, for the list of places a person is signed in. */
    userAgent: text("user_agent"),
    ip: text("ip"),
    lastSeenAt: ts("last_seen_at"),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    data: jsonb("data").$type<Record<string, unknown>>(),
  },
  (t) => [index("audit_org_entity").on(t.orgId, t.entityType, t.entityId)],
);

/** Per-org document numbering: SO-00001, PO-00001, WO-00001... */
export const sequences = pgTable(
  "sequences",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    nextValue: integer("next_value").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key] })],
);

export const units = pgTable(
  "units",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
  },
  (t) => [uniqueIndex("units_org_code").on(t.orgId, t.code)],
);

/** Files attached to any record. Storage is pluggable (local disk, Vercel Blob, S3). */
export const attachments = pgTable(
  "attachments",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    filename: text("filename").notNull(),
    mime: text("mime").notNull().default("application/octet-stream"),
    size: integer("size").notNull().default(0),
    storageKey: text("storage_key").notNull(),
    /** Drawing / document revision letter or number. */
    revision: text("revision").notNull().default("A"),
    kind: text("kind").notNull().default("document"),
    note: text("note"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    current: boolean("current").notNull().default(true),
  },
  (t) => [index("attachments_entity").on(t.orgId, t.entityType, t.entityId)],
);

export const VIEW_SCHEDULES = ["none", "weekly", "daily"] as const;

/** A list screen's filters, saved under a name; pinned to Today, and emailed on a schedule. */
export const views = pgTable(
  "views",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The list it belongs to: the export kind (orders, quotes, invoices, purchase-orders, work-orders, items, inventory, bills, customers, vendors). */
    kind: text("kind").notNull(),
    params: jsonb("params").$type<Record<string, string>>().notNull().default({}),
    pinned: boolean("pinned").notNull().default(false),
    schedule: text("schedule", { enum: VIEW_SCHEDULES }).notNull().default("none"),
    emailTo: text("email_to"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    lastSentAt: ts("last_sent_at"),
  },
  (t) => [index("views_org_kind").on(t.orgId, t.kind)],
);

export const MESSAGE_STATUSES = ["unsent", "queued", "sent", "delivered", "opened", "bounced", "failed"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** An email that left the app: what it was about, who got it, and what the provider reported. */
export const messages = pgTable(
  "messages",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    /** quote, order, po, invoice, statement, digest, view, other */
    kind: text("kind").notNull(),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    to: text("to").notNull(),
    cc: text("cc"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status", { enum: MESSAGE_STATUSES }).notNull().default("queued"),
    providerId: text("provider_id"),
    error: text("error"),
    sentAt: ts("sent_at"),
    deliveredAt: ts("delivered_at"),
    openedAt: ts("opened_at"),
    bouncedAt: ts("bounced_at"),
    sentBy: uuid("sent_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("messages_entity").on(t.orgId, t.entityType, t.entityId), index("messages_provider").on(t.providerId)],
);
