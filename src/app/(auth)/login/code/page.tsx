import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { PENDING_COOKIE, readPendingToken } from "@/modules/platform/signin";
import { verifyCodeAction } from "@/modules/platform/account-actions";

export const metadata = { title: "Sign-in code" };

/** The second step: the six digits from the authenticator app, or a recovery code. */
export default async function LoginCodePage() {
  const pending = readPendingToken((await cookies()).get(PENDING_COOKIE)?.value);
  if (!pending) redirect("/login");
  return (
    <ActionForm action={verifyCodeAction} className="space-y-4">
      <h1 className="text-lg font-semibold">Your sign-in code</h1>
      <p className="text-sm text-ink-2">Open the authenticator app on your phone and type the six digits it shows for Kitwise. Lost the phone? Type one of your recovery codes.</p>
      <Field label="Code">
        <Input name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required placeholder="123456" />
      </Field>
      <SubmitButton className="w-full">Sign in</SubmitButton>
      <p className="text-center text-sm text-ink-3">
        <Link href="/login" className="text-brand hover:underline">
          Start again
        </Link>
      </p>
    </ActionForm>
  );
}
