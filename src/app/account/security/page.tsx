import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { sessions, users } from "@/lib/db/schema";
import { isDemo } from "@/lib/env";
import { qrSvg } from "@/lib/qr";
import { Card, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/fields";
import { CodesForm, TotpSetup } from "@/components/account/codes-form";
import { fmtDateTime } from "@/lib/money";
import { pendingTotp, twoFactorRequiredFor } from "@/modules/platform/signin";
import { beginTotpAction, confirmTotpAction, disableTotpAction, endOtherSessionsAction, endSessionAction, newRecoveryCodesAction } from "@/modules/platform/account-actions";

export const metadata = { title: "Your sign-in" };

/** Browser and system in a few words, from the user-agent string. */
function describe(ua: string | null): string {
  if (!ua) return "A browser";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const system = /iPhone|iPad/.test(ua) ? "iPhone or iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

/** Two-factor sign-in, and every place this person is signed in. */
export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ required?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { required } = await searchParams;
  const db = await getDb();
  const [u] = await db.select({ enabled: users.totpEnabledAt, left: users.recoveryHashes }).from(users).where(eq(users.id, session.user.id));
  const shared = isDemo() || session.user.email.endsWith("@kitwise.demo");
  const pending = u?.enabled ? null : await pendingTotp(db, session.user.id);
  const mustKeep = u?.enabled ? await twoFactorRequiredFor(db, session.user.id) : false;
  const places = shared ? [] : await db.select().from(sessions).where(eq(sessions.userId, session.user.id)).orderBy(desc(sessions.lastSeenAt));
  return (
    <>
      <PageHeader title="Your sign-in" description={`${session.user.name}, ${session.user.email}`} />
      {required && !u?.enabled ? (
        <div role="alert" className="mb-4 rounded border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
          {session.org?.name ?? "Your company"} asks everyone to sign in with a code from an authenticator app. Set it up below to carry on.
        </div>
      ) : null}
      <div className="grid gap-4">
        <Card title="Two-factor sign-in">
          {shared ? (
            <p className="text-sm text-ink-2">The demo accounts are shared by everyone trying the demo, so their sign-in stays as it is. In a company of your own, you can turn this on.</p>
          ) : u?.enabled ? (
            <div className="space-y-3 text-sm">
              <p>
                On since {fmtDateTime(u.enabled)}. Signing in asks for the six digits from your authenticator app. {u.left.length} recovery code{u.left.length === 1 ? "" : "s"} left.
              </p>
              <CodesForm action={newRecoveryCodesAction} label="New recovery codes" variant="secondary">
                <Field label="Your password">
                  <Input name="password" type="password" autoComplete="current-password" required />
                </Field>
              </CodesForm>
              {mustKeep ? (
                <p className="text-xs text-ink-3">A company you belong to asks everyone to use it, so it stays on.</p>
              ) : (
                <CodesForm action={disableTotpAction} label="Turn it off" variant="danger">
                  <Field label="Your password">
                    <Input name="password" type="password" autoComplete="current-password" required />
                  </Field>
                </CodesForm>
              )}
            </div>
          ) : pending ? (
            <TotpSetup qr={await qrSvg(pending.url)} secret={pending.secret} action={confirmTotpAction} next={required ? "/" : null} />
          ) : (
            <div className="space-y-2 text-sm">
              <p className="text-ink-2">Off. With it on, signing in also asks for six digits from an app on your phone, so a stolen password is not enough.</p>
              <form action={beginTotpAction}>
                <Button type="submit" size="sm">
                  Turn on two-factor sign-in
                </Button>
              </form>
            </div>
          )}
        </Card>
        {shared ? null : (
          <Card title="Where you are signed in" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Browser</th>
                  <th>Address</th>
                  <th>Last seen</th>
                  <th>Signed in</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {places.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {describe(p.userAgent)}
                      {p.id === session.id ? <span className="ml-1 text-xs text-good">this browser</span> : null}
                    </td>
                    <td className="font-mono text-xs">{p.ip ?? ""}</td>
                    <td>{p.lastSeenAt ? fmtDateTime(p.lastSeenAt) : ""}</td>
                    <td>{fmtDateTime(p.createdAt)}</td>
                    <td className="text-right">
                      {p.id !== session.id ? (
                        <form action={endSessionAction}>
                          <input type="hidden" name="id" value={p.id} />
                          <button type="submit" className="text-xs text-bad hover:underline">
                            Sign out
                          </button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {places.length > 1 ? (
              <form action={endOtherSessionsAction} className="border-t border-line px-4 py-2">
                <button type="submit" className="text-sm text-bad hover:underline">
                  Sign out everywhere else
                </button>
              </form>
            ) : null}
          </Card>
        )}
      </div>
    </>
  );
}
