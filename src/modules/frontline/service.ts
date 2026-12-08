import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { devices, employees, locations, memberships, type DeviceKind } from "@/lib/db/schema";
import { audit } from "@/lib/audit";

/**
 * The front line (/go): phones and tablets set up for a company, and the
 * people on them identified by a PIN. A device carries a signed cookie that
 * names it; the person signed in on it carries a second, short-lived one.
 */
export class FrontLineError extends Error {}
type Actor = { orgId: string; userId: string };

// --- PINs -------------------------------------------------------------------

/** Four to six digits. */
export function validPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin);
}

/**
 * PINs are looked up, not just checked, so the hash is deterministic: the
 * company id salts it. A short PIN protects a device that is already set up;
 * it is not a password, and wrong guesses lock the pad.
 */
export function hashPin(orgId: string, pin: string): string {
  return createHash("sha256").update(`kitwise-pin:${orgId}:${pin}`).digest("hex");
}

export async function setEmployeePin(db: DbOrTx, actor: Actor, employeeId: string, pin: string | null) {
  const [e] = await db
    .select()
    .from(employees)
    .where(and(eq(employees.id, employeeId), eq(employees.orgId, actor.orgId)));
  if (!e) throw new FrontLineError("Person not found");
  if (pin !== null && !validPin(pin)) throw new FrontLineError("A PIN is 4 to 6 digits");
  const hash = pin === null ? null : hashPin(actor.orgId, pin);
  if (hash) {
    const [taken] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, actor.orgId), eq(employees.pinHash, hash)));
    if (taken && taken.id !== e.id) throw new FrontLineError("Someone else here already has that PIN; pick another");
  }
  await db.update(employees).set({ pinHash: hash, updatedAt: new Date() }).where(eq(employees.id, e.id));
  await audit(db, { ...actor, action: pin === null ? "employee.pin_clear" : "employee.pin_set", entityType: "employee", entityId: e.id });
}

/** A PIN nobody here has yet, for "make one up". */
export async function freePin(db: DbOrTx, orgId: string): Promise<string> {
  const taken = new Set((await db.select({ h: employees.pinHash }).from(employees).where(eq(employees.orgId, orgId))).map((r) => r.h));
  for (let i = 0; i < 200; i++) {
    const pin = String(randomInt(1000, 10000));
    if (/^(\d)\1+$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) continue;
    if (!taken.has(hashPin(orgId, pin))) return pin;
  }
  throw new FrontLineError("Could not find a free PIN");
}

export async function employeeByPin(db: DbOrTx, orgId: string, pin: string) {
  if (!validPin(pin)) return null;
  const [e] = await db
    .select()
    .from(employees)
    .where(and(eq(employees.orgId, orgId), eq(employees.pinHash, hashPin(orgId, pin)), eq(employees.active, true)));
  return e ?? null;
}

// --- Signed tokens ------------------------------------------------------------

function key(purpose: string) {
  return createHash("sha256")
    .update(`kitwise-${purpose}:${process.env.SESSION_SECRET ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? ""}`)
    .digest();
}

function sign(purpose: string, payload: string) {
  return createHmac("sha256", key(purpose)).update(payload).digest("base64url");
}

function verify(purpose: string, payload: string, sig: string) {
  const expected = sign(purpose, payload);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

/** The device cookie: which device, which company. */
export function deviceToken(deviceId: string, orgId: string) {
  const payload = `${deviceId}.${orgId}`;
  return `v1.${payload}.${sign("device", payload)}`;
}

export function parseDeviceToken(token: string | undefined | null): { deviceId: string; orgId: string } | null {
  if (!token?.startsWith("v1.")) return null;
  const parts = token.slice(3).split(".");
  if (parts.length !== 3) return null;
  const [deviceId, orgId, sig] = parts;
  return verify("device", `${deviceId}.${orgId}`, sig) ? { deviceId, orgId } : null;
}

/** How long a person stays signed in on a device after their last action. */
export const SIGNED_IN_MINUTES: Record<DeviceKind, number> = { shared: 5, personal: 12 * 60 };

/** The person cookie: who, on which device, until when. */
export function personToken(employeeId: string, deviceId: string, expiresAt: Date) {
  const payload = `${employeeId}.${deviceId}.${expiresAt.getTime()}`;
  return `p1.${payload}.${sign("person", payload)}`;
}

export function parsePersonToken(token: string | undefined | null, now = Date.now()): { employeeId: string; deviceId: string; expiresAt: number } | null {
  if (!token?.startsWith("p1.")) return null;
  const parts = token.slice(3).split(".");
  if (parts.length !== 4) return null;
  const [employeeId, deviceId, exp, sig] = parts;
  if (!verify("person", `${employeeId}.${deviceId}.${exp}`, sig)) return null;
  if (!(Number(exp) > now)) return null;
  return { employeeId, deviceId, expiresAt: Number(exp) };
}

// --- Devices --------------------------------------------------------------------

/** A code that is easy to read out and type: no 0/O or 1/I. */
function joinCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export const JOIN_MINUTES = 30;

/** A new device, either set up right here or waiting for its link to be opened. */
export async function createDevice(db: DbOrTx, actor: Actor, input: { name: string; kind: DeviceKind; locationId?: string | null; enrolNow?: boolean }) {
  const name = input.name.trim() || (input.kind === "shared" ? "Shared tablet" : "Phone");
  const now = new Date();
  const [d] = await db
    .insert(devices)
    .values({
      orgId: actor.orgId,
      name,
      kind: input.kind,
      locationId: input.locationId || null,
      createdBy: actor.userId,
      enrolledAt: input.enrolNow ? now : null,
      joinCode: input.enrolNow ? null : joinCode(),
      joinExpiresAt: input.enrolNow ? null : new Date(now.getTime() + JOIN_MINUTES * 60_000),
    })
    .returning();
  await audit(db, { ...actor, action: "device.create", entityType: "device", entityId: d.id, data: { name, kind: input.kind } });
  return d;
}

/** Open a join link: the code is used up and the device is set up. */
export async function redeemJoinCode(db: DbOrTx, code: string) {
  const clean = code.trim().toUpperCase();
  if (!clean) return null;
  const [d] = await db.select().from(devices).where(eq(devices.joinCode, clean));
  if (!d || d.revokedAt || !d.joinExpiresAt || d.joinExpiresAt.getTime() < Date.now()) return null;
  const [u] = await db.update(devices).set({ joinCode: null, joinExpiresAt: null, enrolledAt: new Date(), updatedAt: new Date() }).where(eq(devices.id, d.id)).returning();
  await audit(db, { orgId: d.orgId, userId: d.createdBy, action: "device.enrol", entityType: "device", entityId: d.id });
  return u;
}

/** A fresh link for a device that lost its cookie or was never opened. */
export async function newJoinCode(db: DbOrTx, actor: Actor, deviceId: string) {
  const d = await getDevice(db, actor.orgId, deviceId);
  if (d.revokedAt) throw new FrontLineError("That device was removed");
  const [u] = await db
    .update(devices)
    .set({ joinCode: joinCode(), joinExpiresAt: new Date(Date.now() + JOIN_MINUTES * 60_000), updatedAt: new Date() })
    .where(eq(devices.id, d.id))
    .returning();
  return u;
}

export async function getDevice(db: DbOrTx, orgId: string, id: string) {
  const [d] = await db
    .select()
    .from(devices)
    .where(and(eq(devices.id, id), eq(devices.orgId, orgId)));
  if (!d) throw new FrontLineError("Device not found");
  return d;
}

export async function updateDevice(db: DbOrTx, actor: Actor, id: string, patch: { name?: string; kind?: DeviceKind; locationId?: string | null }) {
  const d = await getDevice(db, actor.orgId, id);
  await db
    .update(devices)
    .set({
      name: patch.name?.trim() || d.name,
      kind: patch.kind ?? d.kind,
      locationId: patch.locationId === undefined ? d.locationId : patch.locationId || null,
      updatedAt: new Date(),
    })
    .where(eq(devices.id, d.id));
}

export async function revokeDevice(db: DbOrTx, actor: Actor, id: string) {
  const d = await getDevice(db, actor.orgId, id);
  await db.update(devices).set({ revokedAt: new Date(), joinCode: null, joinExpiresAt: null, updatedAt: new Date() }).where(eq(devices.id, d.id));
  await audit(db, { ...actor, action: "device.revoke", entityType: "device", entityId: d.id, data: { name: d.name } });
}

export async function listDevices(db: DbOrTx, orgId: string) {
  return db
    .select({ d: devices, location: locations.code })
    .from(devices)
    .leftJoin(locations, eq(locations.id, devices.locationId))
    .where(and(eq(devices.orgId, orgId), isNull(devices.revokedAt)))
    .orderBy(asc(devices.name));
}

/** Too many wrong PINs in a row locks the pad for a minute. */
export const PIN_TRIES = 5;

/** Record a PIN attempt on a device; true when the pad is locked. */
export async function pinAttempt(db: DbOrTx, deviceId: string, ok: boolean): Promise<{ locked: boolean; until?: Date }> {
  const [d] = await db.select().from(devices).where(eq(devices.id, deviceId));
  if (!d) return { locked: false };
  if (ok) {
    await db.update(devices).set({ failedPins: 0, lockedUntil: null, lastSeenAt: new Date() }).where(eq(devices.id, d.id));
    return { locked: false };
  }
  const failed = d.failedPins + 1;
  const until = failed >= PIN_TRIES ? new Date(Date.now() + 60_000) : null;
  await db
    .update(devices)
    .set({ failedPins: until ? 0 : failed, lockedUntil: until })
    .where(eq(devices.id, d.id));
  return until ? { locked: true, until } : { locked: false };
}

/**
 * Who the device acts as in the books and the audit log: the person's own
 * login when they have one, else whoever set the device up, else an owner.
 */
export async function actingUser(db: DbOrTx, orgId: string, device: { createdBy: string | null } | null, employee: { userId: string | null } | null): Promise<string> {
  if (employee?.userId) return employee.userId;
  if (device?.createdBy) return device.createdBy;
  const [owner] = await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner")))
    .limit(1);
  if (!owner) throw new FrontLineError("This company has no owner");
  return owner.userId;
}
