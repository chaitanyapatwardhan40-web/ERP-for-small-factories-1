import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { MIN_PASSWORD } from "@/lib/auth/password-rules";
import { peekPasswordReset } from "@/modules/platform/signin";
import { resetPasswordAction } from "@/modules/platform/account-actions";

export const metadata = { title: "New password" };

/** The link from the email: a form, so a mail scanner opening the link uses nothing up. */
export default async function ResetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await peekPasswordReset(await getDb(), token);
  if (!link) {
    return (
      <div className="space-y-3">
        <h1 className="text-lg font-semibold">This link has been used or has run out</h1>
        <p className="text-sm text-ink-2">Links to set a new password work once, for an hour.</p>
        <Link href="/login/forgot" className="text-sm text-brand hover:underline">
          Ask for a new link
        </Link>
      </div>
    );
  }
  return (
    <ActionForm action={resetPasswordAction} className="space-y-4">
      <h1 className="text-lg font-semibold">A new password for {link.email}</h1>
      <input type="hidden" name="token" value={token} />
      <Field label="New password" hint={`At least ${MIN_PASSWORD} characters; a phrase is easiest`}>
        <Input name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} required />
      </Field>
      <Field label="The same again">
        <Input name="confirm" type="password" autoComplete="new-password" required />
      </Field>
      <SubmitButton className="w-full">Set the password</SubmitButton>
      <p className="text-xs text-ink-3">Anywhere this account is signed in is signed out.</p>
    </ActionForm>
  );
}
