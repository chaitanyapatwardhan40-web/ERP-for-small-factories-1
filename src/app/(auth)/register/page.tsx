import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { registerAction } from "@/modules/platform/actions";
import { BusinessTypePicker } from "@/components/forms/business-type";
import { BUSINESS_TYPES, type BusinessType } from "@/lib/modes";
import { PRICING } from "@/lib/pricing";

export const metadata = { title: "Start your trial" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const { type } = await searchParams;
  const preset = BUSINESS_TYPES.find((t) => t.id === type)?.id as BusinessType | undefined;
  return (
    <ActionForm action={registerAction} className="space-y-4">
      <div>
        <h1 className="text-lg font-medium">Start your {PRICING.trialDays}-day trial</h1>
        <p className="text-sm text-ink-2">No card needed. Your company is ready to use in a minute, with a checklist for the first hour.</p>
      </div>
      <Field label="Company name">
        <Input name="shopName" required placeholder="Your company" />
      </Field>
      <Field label="Your name">
        <Input name="name" required autoComplete="name" />
      </Field>
      <Field label="Email">
        <Input name="email" type="email" required autoComplete="email" />
      </Field>
      <Field label="Password" hint="At least 10 characters; a phrase is easiest">
        <Input name="password" type="password" required minLength={10} autoComplete="new-password" />
      </Field>
      <Field label="What do you do?" hint="Sets up the parts you need and the version the trial is on; switch freely during the trial">
        <BusinessTypePicker value={preset} withVersion />
      </Field>
      <SubmitButton className="w-full">Start the trial</SubmitButton>
      <p className="text-center text-sm text-ink-3">
        Already have an account?{" "}
        <Link href="/login" className="text-brand hover:underline">
          Sign in
        </Link>
      </p>
    </ActionForm>
  );
}
