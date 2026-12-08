import { NextResponse, type NextRequest } from "next/server";
import { PERSON_COOKIE } from "@/modules/frontline/session";

/** Sign the person out of this device (a shared tablet does it after a quiet spell). */
export async function GET(req: NextRequest) {
  const res = NextResponse.redirect(new URL("/go", req.url));
  res.cookies.delete(PERSON_COOKIE);
  return res;
}
