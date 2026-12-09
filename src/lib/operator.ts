import "server-only";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

/**
 * The people who run this Kitwise site: their sign-in emails in
 * KITWISE_OPERATORS (comma-separated). They see the companies on the site,
 * their versions and billing, the status page's incidents and the backups,
 * and never a company's records: for that, the company adds them as a person.
 */
export function operatorEmails(): string[] {
  return (process.env.KITWISE_OPERATORS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isOperator(email: string | null | undefined): boolean {
  return !!email && operatorEmails().includes(email.toLowerCase());
}

export async function requireOperator() {
  const session = await getSession();
  if (!session) redirect("/login?next=/operator");
  if (!isOperator(session.user.email)) notFound();
  return session;
}
