import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { currentDevice, currentPerson } from "@/modules/frontline/session";
import { resolveCode } from "@/modules/frontline/resolve";

/**
 * Where a printed QR code lands. On a front-line phone or tablet it opens the
 * /go screen for the record (after the PIN, if nobody is signed in); in the
 * office it opens the record's page; anywhere else it asks to sign in first.
 */
export default async function ScannedCode({ params, searchParams }: { params: Promise<{ path: string[] }>; searchParams: Promise<{ lot?: string }> }) {
  const { path } = await params;
  const { lot } = await searchParams;
  if (path.length < 2) notFound();
  const [letter, ...rest] = path.map((p) => decodeURIComponent(p));
  const code = `/q/${letter}/${encodeURIComponent(rest.join("/"))}${lot ? `?lot=${encodeURIComponent(lot)}` : ""}`;
  const device = await currentDevice();
  const session = device ? null : await getSession();
  const orgId = device?.orgId ?? session?.org?.id;
  if (!orgId) redirect(`/login?next=${encodeURIComponent(code)}`);
  const db = await getDb();
  const hit = await resolveCode(db, orgId, code);
  if (!hit) {
    if (device) redirect(`/go?done=${encodeURIComponent(`Nothing here has the code ${rest.join("/")}`)}`);
    notFound();
  }
  if (device) {
    const person = await currentPerson(device);
    redirect(person ? hit.go : `/go?next=${encodeURIComponent(hit.go)}`);
  }
  redirect(hit.office);
}
