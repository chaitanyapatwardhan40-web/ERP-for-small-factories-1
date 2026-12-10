import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input } from "@/components/ui/fields";
import { DEMO_LOGIN, showsDemoLogin } from "@/lib/env";
import { safeNext } from "@/lib/next-path";
import { demoEnterAction, loginAction } from "@/modules/platform/actions";
import { GUIDES } from "@/content/business";

export const metadata = { title: "Sign in" };
// Demo mode is decided by the server environment at request time.
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  const { next: asked, reset } = await searchParams;
  const next = safeNext(asked);
  const demo = showsDemoLogin();
  const samples = GUIDES.filter((g) => g.sample);
  return (
    <div className="space-y-5">
      {reset ? (
        <div role="status" className="rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">
          Password set. Sign in with it.
        </div>
      ) : null}
      {demo ? (
        <section aria-label="Sample shops">
          <h1 className="text-[15px] font-semibold">Open the sample shop</h1>
          <p className="mt-0.5 text-xs text-ink-2">A shop with its own customers, jobs, stock and books. You go in as the owner; nothing you change is kept for long.</p>
          <div className="mt-3 grid gap-2">
            {samples.map((g) => (
              <form key={g.slug} action={demoEnterAction}>
                <input type="hidden" name="type" value={g.sample!.type} />
                {next ? <input type="hidden" name="next" value={next} /> : null}
                <button type="submit" className="group flex w-full items-center gap-3 rounded-md border border-line bg-white px-3 py-2.5 text-left hover:border-brand hover:bg-brand-soft">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="text-sm font-medium">{g.sample!.name}</span>
                      <span className="rounded-full border border-line bg-paper px-2 py-px text-[11px] text-ink-2 group-hover:border-brand/30 group-hover:bg-white">{g.short}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-ink-2">{g.sample!.line}</span>
                  </span>
                  <span className="text-sm text-brand" aria-hidden>
                    →
                  </span>
                </button>
              </form>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-3">
            <Link href="/for" className="text-brand hover:underline">
              How job shops and contract manufacturers use Kitwise
            </Link>
          </p>
        </section>
      ) : null}
      {demo ? (
        <div className="flex items-center gap-3 text-xs text-ink-3">
          <span className="h-px flex-1 bg-line" />
          or sign in
          <span className="h-px flex-1 bg-line" />
        </div>
      ) : null}
      <ActionForm action={loginAction} className="space-y-4">
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <Field label="Email">
          <Input name="email" type="email" autoComplete="email" required defaultValue={demo ? DEMO_LOGIN.email : undefined} placeholder="you@company.com" />
        </Field>
        <Field label="Password">
          <Input name="password" type="password" autoComplete="current-password" required defaultValue={demo ? DEMO_LOGIN.password : undefined} />
        </Field>
        <SubmitButton className="w-full" variant={demo ? "secondary" : undefined}>
          Sign in
        </SubmitButton>
        {!demo ? (
          <p className="text-center text-sm">
            <Link href="/login/forgot" className="text-brand hover:underline">
              Forgot your password?
            </Link>
          </p>
        ) : null}
        {demo ? (
          <div className="rounded border border-line bg-paper px-3 py-2 text-xs text-ink-2">
            <div className="mb-1 font-medium text-ink">Demo accounts, to see what each role can do</div>
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <span className="mono">owner@kitwise.demo</span>
              <span>Owner, everything</span>
              <span className="mono">office@kitwise.demo</span>
              <span>Office: sell, buy, bill</span>
              <span className="mono">floor@kitwise.demo</span>
              <span>Floor and warehouse</span>
              <span className="mono">accountant@kitwise.demo</span>
              <span>Accountant: looks everywhere, works in the books</span>
            </div>
            <div className="mt-1">
              Password <span className="mono">kitwise-demo</span> for all four. The other sample companies are under the company name at the top.
            </div>
          </div>
        ) : null}
        <p className="text-center text-sm text-ink-3">
          New here?{" "}
          <Link href="/register" className="text-brand hover:underline">
            Start a free trial
          </Link>
        </p>
        <p className="text-center text-xs text-ink-3">
          <Link href="/for" className="hover:text-ink">
            For your shop
          </Link>
          {" · "}
          <Link href="/pricing" className="hover:text-ink">
            Pricing
          </Link>
          {" · "}
          <Link href="/status" className="hover:text-ink">
            Status
          </Link>
          {" · "}
          <Link href="/changelog" className="hover:text-ink">
            What changed
          </Link>
        </p>
      </ActionForm>
    </div>
  );
}
