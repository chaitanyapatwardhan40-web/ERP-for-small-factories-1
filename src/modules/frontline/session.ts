import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isDemo } from "@/lib/env";
import { devices, employees, orgs, type DeviceKind, type OrgSettings } from "@/lib/db/schema";
import { modesOf, type Modes } from "@/lib/modes";
import { actingUser, deviceToken, parseDeviceToken, parsePersonToken, personToken, SIGNED_IN_MINUTES } from "./service";
import { accessFor } from "@/modules/billing/access";

export const DEVICE_COOKIE = "kw_device";
export const PERSON_COOKIE = "kw_go";

export type GoDevice = {
  id: string;
  orgId: string;
  name: string;
  kind: DeviceKind;
  locationId: string | null;
  createdBy: string | null;
  orgName: string;
  settings: OrgSettings;
};

export type GoCtx = {
  orgId: string;
  device: GoDevice;
  employee: typeof employees.$inferSelect;
  /** Who the books and the audit log record. */
  actor: { orgId: string; userId: string };
  modes: Modes;
};

function cookieOptions(expires: Date) {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", expires };
}

/** The device this browser is set up as, if any. */
export async function currentDevice(): Promise<GoDevice | null> {
  const jar = await cookies();
  const t = parseDeviceToken(jar.get(DEVICE_COOKIE)?.value);
  if (!t) return null;
  const db = await getDb();
  const [row] = await db.select({ d: devices, org: orgs }).from(devices).innerJoin(orgs, eq(orgs.id, devices.orgId)).where(eq(devices.id, t.deviceId));
  if (row) {
    if (row.d.revokedAt || !row.d.enrolledAt || row.d.orgId !== t.orgId) return null;
    return { id: row.d.id, orgId: row.org.id, name: row.d.name, kind: row.d.kind, locationId: row.d.locationId, createdBy: row.d.createdBy, orgName: row.org.name, settings: row.org.settings };
  }
  // The in-memory demo keeps one copy of the data per server: the device may
  // have been set up on another copy. The signed cookie is enough there.
  if (isDemo()) {
    const [org] = await db.select().from(orgs).where(eq(orgs.id, t.orgId));
    if (org) return { id: t.deviceId, orgId: org.id, name: "This device", kind: "shared", locationId: null, createdBy: null, orgName: org.name, settings: org.settings };
  }
  return null;
}

/** The person signed in on this device, if their PIN session is still good. */
export async function currentPerson(device: GoDevice) {
  const jar = await cookies();
  const t = parsePersonToken(jar.get(PERSON_COOKIE)?.value);
  if (!t || t.deviceId !== device.id) return null;
  const db = await getDb();
  const [e] = await db
    .select()
    .from(employees)
    .where(and(eq(employees.id, t.employeeId), eq(employees.orgId, device.orgId), eq(employees.active, true)));
  return e ?? null;
}

/** For every /go page and action: the device and the person, or back to the PIN pad. */
export async function requireGo(): Promise<GoCtx> {
  const device = await currentDevice();
  if (!device) redirect("/go");
  const employee = await currentPerson(device);
  if (!employee) redirect("/go");
  const db = await getDb();
  // A company whose trial or payments stopped is read-only; the floor sees why instead of its work.
  if ((await accessFor(db, device.orgId, device.settings)).state === "locked") redirect("/go/locked");
  const userId = await actingUser(db, device.orgId, device, employee);
  return { orgId: device.orgId, device, employee, actor: { orgId: device.orgId, userId }, modes: modesOf(device.settings) };
}

export async function setDeviceCookie(deviceId: string, orgId: string) {
  const jar = await cookies();
  jar.set(DEVICE_COOKIE, deviceToken(deviceId, orgId), cookieOptions(new Date(Date.now() + 400 * 86_400_000)));
}

export async function clearDeviceCookie() {
  const jar = await cookies();
  jar.delete(DEVICE_COOKIE);
  jar.delete(PERSON_COOKIE);
}

/** Sign a person in (or keep them in after an action): a shared tablet lets go quickly. */
export async function setPersonCookie(employeeId: string, device: GoDevice) {
  const jar = await cookies();
  const expires = new Date(Date.now() + SIGNED_IN_MINUTES[device.kind] * 60_000);
  jar.set(PERSON_COOKIE, personToken(employeeId, device.id, expires), cookieOptions(expires));
}

export async function clearPersonCookie() {
  const jar = await cookies();
  jar.delete(PERSON_COOKIE);
}
