import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { registerAction } from "@/modules/platform/actions";
import { ShopTypePicker } from "@/components/forms/shop-type";
import { isShopType } from "@/lib/modes";
import { PRICING, fmtPrice } from "@/lib/pricing";

export const metadata = { title: "Start your trial" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const { type } = await searchParams;
  const preset = isShopType(type) ? type : undefined;
  return (
    <ActionForm action={registerAction} className="space-y-4">
      <div>
        <h1 className="text-lg font-medium">Start your {PRICING.trialDays}-day trial</h1>
        <p className="text-sm text-ink-2">No card needed. Your shop is ready to use in a minute, with a checklist for the first hour. Then {fmtPrice()} a month, everyone included.</p>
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
      <Field label="What does your shop do?" hint="Sets up work centers with starting rates and your first inspection plans; change any of them later">
        <ShopTypePicker value={preset} />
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
