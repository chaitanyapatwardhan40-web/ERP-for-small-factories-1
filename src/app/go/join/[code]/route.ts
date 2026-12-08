import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { redeemJoinCode, deviceToken } from "@/modules/frontline/service";
import { DEVICE_COOKIE, PERSON_COOKIE } from "@/modules/frontline/session";

/** Opened on the phone or tablet being set up: the link's code is used up and the device remembers its company. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const db = await getDb();
  const device = await redeemJoinCode(db, code);
  if (!device) return NextResponse.redirect(new URL("/go?join=expired", req.url));
  const res = NextResponse.redirect(new URL("/go", req.url));
  res.cookies.set(DEVICE_COOKIE, deviceToken(device.id, device.orgId), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(Date.now() + 400 * 86_400_000),
  });
  res.cookies.delete(PERSON_COOKIE);
  return res;
}
