import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { forgotPasswordAction } from "@/modules/platform/account-actions";

export const metadata = { title: "Forgot your password" };

export default function ForgotPage() {
  return (
    <ActionForm action={forgotPasswordAction} className="space-y-4">
      <h1 className="text-lg font-semibold">Set a new password</h1>
      <p className="text-sm text-ink-2">Give the email you sign in with. If it has an account, a link to set a new password goes to it. The link works once, for an hour.</p>
      <Field label="Email">
        <Input name="email" type="email" autoComplete="email" required />
      </Field>
      <SubmitButton className="w-full">Send the link</SubmitButton>
      <p className="text-center text-sm text-ink-3">
        <Link href="/login" className="text-brand hover:underline">
          Back to sign in
        </Link>
      </p>
    </ActionForm>
  );
}
