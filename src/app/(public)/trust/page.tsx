import { databaseUrl } from "@/lib/env";
import { SUPPORT } from "@/lib/pricing";
import { getDb } from "@/lib/db";
import { fmtDateTime } from "@/lib/money";
import { lastBackup, lastDrill } from "@/modules/ops/backup";
import { fenceStatus } from "@/lib/db/fence";

export const metadata = { title: "Trust" };
export const dynamic = "force-dynamic";

/** Who keeps what, read from this site's own set-up, so the page cannot say more than is true. */
function providers() {
  const db = databaseUrl() ?? "";
  const neon = /neon\.tech|neon\.com/.test(db);
  return {
    host: process.env.VERCEL ? "Vercel, in its Washington D.C. region (United States)" : "its own server",
    database: neon ? "Neon, a managed PostgreSQL service, in the United States" : db ? "a managed PostgreSQL database" : "an embedded PostgreSQL database on this server",
    neon,
    files: process.env.BLOB_READ_WRITE_TOKEN ? "in Vercel Blob storage" : "on the server's own disk",
    list: [
      process.env.VERCEL ? ["Vercel", "Hosting, files and backups"] : null,
      neon ? ["Neon", "The database"] : null,
      process.env.STRIPE_SECRET_KEY ? ["Stripe", "Your subscription to Kitwise. Pay links on your invoices use your own Stripe account, if you connect one."] : null,
      process.env.RESEND_API_KEY ? ["Resend", "Email the app sends for you"] : null,
      process.env.ANTHROPIC_API_KEY ? ["Anthropic", "Reading the bills and purchase orders you drop in, the import assistant, and free-form questions to the assistant, when used"] : null,
      ["EasyPost, Shopify and a company's own Stripe account", "Only for a company that connects them itself"],
    ].filter(Boolean) as [string, string][],
  };
}

const qa = (fence: string): [string, string][] => [
  [
    "Is our data kept apart from other companies'?",
    fence === "on"
      ? "Yes. Every query the application makes is limited to your company, and the parts outsiders reach (the API, the customer portal, the order page, incoming webhooks) also run under PostgreSQL row-level security, so a mistake there cannot reach another company's records."
      : "Yes. Every query the application makes is limited to your company. (PostgreSQL row-level security, a second check under that one, is not available on this site's database user.)",
  ],
  ["Is data encrypted in transit and at rest?", "In transit, always: HTTPS for every page and TLS to the database. At rest, by the database and storage providers, and backups are encrypted again by us (AES-256-GCM) with a key only the server holds."],
  [
    "Does the AI change our records on its own?",
    "No. It reads documents (a vendor's bill, a customer's PO) and rephrases questions. What it reads is shown beside the document as a proposal, and nothing is recorded until a person confirms it; each reading is kept with its document and who confirmed it. Without an AI key, PDFs are read from their own text, on the server.",
  ],
  ["Do you support multi-factor sign-in?", "Yes: codes from an authenticator app, with recovery codes. An owner can require it for everyone in the company. Single sign-on (SSO) is not offered yet."],
  ["How are passwords kept?", "Hashed with scrypt and a salt per person; never stored or shown. New passwords must be at least 10 characters and not a common one; wrong tries are limited."],
  ["Who at Kitwise can see our records?", "No one by default. The people who run the service see each company's name, version and billing and who its people are, not its records. To look at your records, for support, someone at your company adds them as a person, and the audit log shows it."],
  ["Do you have SOC 2 or ISO 27001?", "Kitwise itself has not been audited. The hosting and database providers publish their own reports on their trust pages."],
  ["Has the application been penetration tested?", "Not by an outside firm yet. Report a problem to the support address and we answer within one business day."],
  ["What happens to our data if we cancel?", "The company becomes read-only and stays exportable. On request we erase it and confirm in writing; backups holding it age out within 30 days."],
  ["Will you tell us about a breach?", "Yes: the owner of each company affected is told by email within 72 hours of us learning of it, with what happened and what to do."],
  ["Where is the data?", "In the United States, with the providers listed below."],
];

export default async function TrustPage() {
  const p = providers();
  let drill: Awaited<ReturnType<typeof lastDrill>> = null;
  let backedUp: Date | null = null;
  let fence = "off";
  try {
    const db = await getDb();
    drill = await lastDrill(db);
    const last = await lastBackup(db);
    // A copy older than two days means the nightly job is not running: say so rather than promise it.
    backedUp = last && Date.now() - last.getTime() < 2 * 86_400_000 ? last : null;
    fence = await fenceStatus(db);
  } catch {}
  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Trust</h1>
        <p className="mt-2 text-[15px] text-ink-2">Where your data lives, how it is backed up, who can see it, and what happens if we close. The answers below come from how this site is set up today.</p>
      </div>

      <section>
        <h2 className="text-lg font-semibold">Where your data lives</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
          <li>The application runs on {p.host}.</li>
          <li>
            Records are in {p.database}
            {p.neon ? ", which encrypts stored data with AES-256 and accepts only encrypted (TLS) connections" : ""}.
          </li>
          <li>Drawings, photos and other files are kept {p.files}.</li>
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Backups</h2>
        <p className="mt-2 text-sm text-ink-2">
          {backedUp
            ? `Every night the whole database is copied, encrypted with AES-256-GCM under a key only the server holds, and kept for 30 days; the last copy was made on ${fmtDateTime(backedUp)}. Each quarter the newest copy is restored into a spare database and every table checked against it${drill?.at ? `; the last restore passed on ${fmtDateTime(drill.at)} and took ${Math.max(1, Math.round((drill.ms ?? 0) / 1000))} seconds` : ""}.`
            : "Nightly encrypted backups are not running on this site yet."}
          {p.neon ? " Neon also keeps its own history of the database for point-in-time restores." : ""}
        </p>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Who can see it</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
          <li>The people your owner adds, each with a role: owner, office, floor, accountant (looks everywhere, changes only the books) or read-only.</li>
          <li>Customers see only their own orders, shipments and invoices in the portal, after signing in with a link sent to their email.</li>
          <li>Systems you connect see only what their API key allows, and every call is logged.</li>
          <li>The people who run Kitwise see your company&apos;s name, version and billing and who its people are (name, email, whether they use two-factor sign-in), not your records, unless you add them as a person to help. What they do for you (a reset link, a temporary password, signing someone out) is in your audit log.</li>
          <li>Every change is in the audit log with who made it and when.</li>
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-semibold">How it is kept safe</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-2">
          <li>HTTPS on every page; sign-in cookies that scripts cannot read.</li>
          <li>Two-factor sign-in with an authenticator app, which an owner can require for everyone; every browser a person is signed in on is listed and can be signed out.</li>
          <li>Limits on guessing passwords and codes; a forgotten password is reset by a link that works once.</li>
          <li>Keys for outside services (EasyPost, Shopify, your Stripe account) and webhook secrets are encrypted in the database; API keys are kept only as hashes.</li>
          <li>Database row-level security on the API, the portal, the order page and incoming webhooks ({fence === "on" ? "on for this site" : "not available on this site's database user"}).</li>
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-semibold">If Kitwise closes</h2>
        <p className="mt-2 text-sm text-ink-2">
          Owners are told by email at least 90 days ahead. Export everything stays open to the last day, and anyone who asks gets a copy of their company&apos;s database. Then the data is erased and the backups age out.
        </p>
      </section>

      <section>
        <h2 className="text-lg font-semibold">The questions security questionnaires ask</h2>
        <dl className="mt-2 divide-y divide-line rounded-md border border-line bg-white text-sm">
          {qa(fence).map(([q, a]) => (
            <div key={q} className="grid gap-1 px-4 py-2.5 md:grid-cols-[260px_1fr]">
              <dt className="font-medium">{q}</dt>
              <dd className="text-ink-2">{a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Providers that handle your data</h2>
        <table className="data mt-2 rounded border border-line bg-white">
          <tbody>
            {p.list.map(([name, what]) => (
              <tr key={name}>
                <td className="font-medium">{name}</td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-sm text-ink-2">
          Questions, or a questionnaire to fill in: <a href={`mailto:${SUPPORT.email}`} className="text-brand hover:underline">{SUPPORT.email}</a>. Uptime and incidents are on the{" "}
          <a href="/status" className="text-brand hover:underline">
            status page
          </a>
          .
        </p>
      </section>
    </div>
  );
}
