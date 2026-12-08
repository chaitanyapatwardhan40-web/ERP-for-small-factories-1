/**
 * Runtime configuration, read from the environment once per call so tests
 * and scripts can change it.
 */

/** Postgres connection string, from DATABASE_URL or the names the Vercel
 *  Neon/Supabase integrations use. Undefined means "embedded database". */
export function databaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || undefined;
}

/**
 * The same database without the connection pooler, for migrations: their lock
 * belongs to one connection, which a pooler does not keep. The Neon and
 * Supabase integrations set it next to the pooled one; without it the pooled
 * string is used.
 */
export function directDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  return process.env.POSTGRES_URL_NON_POOLING || databaseUrl();
}

/**
 * Demo mode runs the app on an in-memory database loaded from a bundled
 * snapshot of the sample company, so it can be deployed with no database at
 * all. It is on when KITWISE_DEMO=1, or automatically on Vercel when no
 * database is configured. KITWISE_DEMO=0 switches it off.
 *
 * Serverless instances do not share memory, so in demo mode each instance
 * has its own copy of the data: sign-in is stateless (a signed cookie) so
 * every instance accepts it, but a record created on one instance is not
 * visible on another. For a persistent demo attach a Postgres database and
 * set KITWISE_SEED=demo.
 */
export function isDemo(): boolean {
  const flag = process.env.KITWISE_DEMO;
  if (flag === "1" || flag === "true") return true;
  if (flag === "0" || flag === "false") return false;
  return !!process.env.VERCEL && !databaseUrl();
}

/** KITWISE_SEED=demo loads the sample company into an empty database on first start. */
export function seedsSampleCompany(): boolean {
  return process.env.KITWISE_SEED === "demo";
}

/**
 * A real database holding the sample companies for everyone trying the demo
 * (KITWISE_SEED=demo with DATABASE_URL). They are put back as built every
 * night, so the demo accounts keep their password and changes last a day.
 */
export function sharedSamples(): boolean {
  return !!databaseUrl() && seedsSampleCompany();
}

/** Whether the login page should offer the sample company's accounts. */
export function showsDemoLogin(): boolean {
  return isDemo() || seedsSampleCompany();
}

export const DEMO_LOGIN = { email: "owner@kitwise.demo", password: "kitwise-demo" } as const;

/** The site's address, for links in email: set APP_URL, else Vercel's, else local. */
export function appUrl(): string {
  const raw =
    process.env.APP_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${process.env.PORT ?? 3000}`);
  return raw.replace(/\/$/, "");
}
