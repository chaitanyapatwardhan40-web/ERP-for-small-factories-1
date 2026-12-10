import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { billing, inspectionPlans, locations, memberships, orgs, units, users, workCenters } from "@/lib/db/schema";
import { EDITION_INFO, editionFor, editionForType } from "@/lib/editions";
import { shopProfile } from "@/lib/shops";
import { TRIAL_DAYS } from "@/modules/billing/access";
import { hashPassword } from "@/lib/auth/password";
import { seedBooks } from "@/modules/books/service";
import { businessTypeOf, modesForType, modesOf, type BusinessType, type Modes } from "@/lib/modes";

export class PlatformError extends Error {}

export function slugify(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 40) || "shop";
}

export async function registerUser(db: DbOrTx, input: { email: string; name: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) throw new PlatformError("An account with that email already exists. Sign in instead.");
  if (input.password.length < 8) throw new PlatformError("Password must be at least 8 characters");
  const [user] = await db
    .insert(users)
    .values({ email, name: input.name.trim(), passwordHash: await hashPassword(input.password) })
    .returning();
  return user;
}

/** Create a shop with the defaults it needs on day one: places for stock, the books, units, and work centers for its kind of work. */
export async function createOrg(db: DbOrTx, input: { name: string; ownerUserId: string; overheadPct?: number; taxRatePct?: number; businessType?: BusinessType; modes?: Partial<Modes> }) {
  const type = { id: input.businessType ?? "manufacturer" };
  const modes: Modes = { ...modesForType(type.id), ...(input.modes ?? {}) };
  // The trial starts on the plan (a shop), or on the older version that fits a company of another trade.
  const typeEdition = editionForType(type.id);
  const fits = (Object.keys(modes) as (keyof Modes)[]).every((k) => !modes[k] || EDITION_INFO[typeEdition].parts.includes(k));
  const edition = fits ? typeEdition : editionFor(modes);
  let slug = slugify(input.name);
  const [taken] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug));
  if (taken) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
  const [org] = await db
    .insert(orgs)
    .values({
      name: input.name.trim(),
      slug,
      settings: {
        currency: "USD",
        fiscalYearStartMonth: 1,
        defaultTermsDays: 30,
        defaultTaxRatePct: input.taxRatePct ?? 0,
        overheadPct: input.overheadPct ?? 25,
        defaultMarginPct: 30,
        businessType: type.id,
        modes,
        edition,
      },
    })
    .returning();
  await db.insert(memberships).values({ orgId: org.id, userId: input.ownerUserId, role: "owner" });
  await db.insert(billing).values({ orgId: org.id, edition, status: "trialing", trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000) });
  await seedBooks(db, org.id);
  await db.insert(locations).values([
    { orgId: org.id, code: "MAIN", name: "Main stock", type: "stock" },
    { orgId: org.id, code: "WIP", name: "Shop floor", type: "wip" },
    { orgId: org.id, code: "SHIP", name: "Shipping dock", type: "shipping" },
    { orgId: org.id, code: "QUAR", name: "Quarantine", type: "quarantine" },
  ]);
  await db.insert(units).values(
    [
      ["ea", "Each"],
      ["case", "Case"],
      ["box", "Box"],
      ["ft", "Feet"],
      ["in", "Inches"],
      ["sqft", "Square feet"],
      ["lb", "Pounds"],
      ["oz", "Ounces"],
      ["kg", "Kilograms"],
      ["g", "Grams"],
      ["L", "Liters"],
      ["ml", "Milliliters"],
      ["hr", "Hours"],
    ].map(([code, name]) => ({ orgId: org.id, code, name })),
  );
  const profile = shopProfile(type.id);
  await db.insert(workCenters).values(profile.centers.map((c) => ({ orgId: org.id, ...c })));
  if (profile.plans.length) await db.insert(inspectionPlans).values(profile.plans.map((p) => ({ orgId: org.id, ...p })));
  await db.update(orgs).set({ settings: { ...org.settings, shop: { workCenters: profile.centers.length } } }).where(eq(orgs.id, org.id));
  return { ...org, settings: { ...org.settings, shop: { workCenters: profile.centers.length } } };
}

export async function addMember(db: DbOrTx, orgId: string, email: string, role: "owner" | "office" | "shop" | "accountant" | "readonly") {
  const [user] = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase()));
  if (!user) throw new PlatformError("No account with that email yet. Ask them to register first, then add them.");
  const [existing] = await db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, user.id)));
  if (existing) {
    await db.update(memberships).set({ role }).where(eq(memberships.id, existing.id));
    return existing;
  }
  const [m] = await db.insert(memberships).values({ orgId, userId: user.id, role }).returning();
  return m;
}

export async function orgsForUser(db: DbOrTx, userId: string) {
  return db
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug, role: memberships.role })
    .from(memberships)
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(eq(memberships.userId, userId))
    // Oldest first, so signing in always lands in the same company.
    .orderBy(asc(orgs.createdAt), asc(orgs.name));
}

/** The parts of the system a company has switched on. */
export async function orgModes(db: DbOrTx, orgId: string): Promise<Modes> {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return modesOf(org?.settings);
}

/** What kind of business a company is and which parts it has switched on. */
export async function orgProfile(db: DbOrTx, orgId: string): Promise<{ name: string; modes: Modes; businessType: BusinessType; sample: boolean }> {
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return { name: org?.name ?? "", modes: modesOf(org?.settings), businessType: businessTypeOf(org?.settings), sample: !!org?.settings.demoBuiltOn };
}
