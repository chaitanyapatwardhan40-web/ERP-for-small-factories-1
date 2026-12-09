"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/fields";
import type { CodesState } from "@/modules/platform/account-actions";

type CodesAction = (prev: CodesState, f: FormData) => Promise<CodesState>;

function Submit({ label, variant }: { label: string; variant?: "secondary" | "danger" }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size="sm" disabled={pending}>
      {pending ? "…" : label}
    </Button>
  );
}

function Codes({ codes }: { codes: string[] }) {
  return (
    <div className="rounded border border-line bg-paper p-3">
      <div className="mb-1 text-xs font-medium text-ink-2">Recovery codes: each works once if the phone is lost. Write them down now; they are not shown again.</div>
      <div className="grid grid-cols-2 gap-1 font-mono text-sm">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
    </div>
  );
}

/**
 * A small form whose answer may carry recovery codes: shown once, to write
 * down or print, never again.
 */
export function CodesForm({ action, label, variant, children }: { action: CodesAction; label: string; variant?: "secondary" | "danger"; children?: React.ReactNode }) {
  const [state, run] = useActionState(action, undefined);
  return (
    <form action={run} className="space-y-2">
      {state?.error ? (
        <div role="alert" className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          {state.error}
        </div>
      ) : null}
      {state?.ok ? (
        <div role="status" className="rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">
          {state.ok}
        </div>
      ) : null}
      {state?.codes?.length ? <Codes codes={state.codes} /> : null}
      {children}
      <Submit label={label} variant={variant} />
    </form>
  );
}

/**
 * Turning two-factor sign-in on: the code to scan, the key to type, and the
 * first six digits. Once it is on, only the recovery codes stay on screen,
 * until the person says they have them.
 */
export function TotpSetup({ qr, secret, action, next }: { qr: string; secret: string; action: CodesAction; next: string | null }) {
  const [state, run] = useActionState(action, undefined);
  const router = useRouter();
  if (state?.codes?.length)
    return (
      <div className="space-y-3 text-sm">
        <div role="status" className="rounded border border-good/30 bg-good-soft px-3 py-2 text-good">
          {state.ok}
        </div>
        <Codes codes={state.codes} />
        <Button type="button" size="sm" onClick={() => (next ? router.push(next) : router.refresh())}>
          Done: I have written them down
        </Button>
      </div>
    );
  return (
    <div className="grid gap-4 text-sm md:grid-cols-[180px_1fr]">
      <div className="rounded border border-line bg-white p-2" dangerouslySetInnerHTML={{ __html: qr }} />
      <div className="space-y-2">
        <p>1. Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy) and scan the code, or type this key:</p>
        <p className="break-all font-mono text-xs">{secret.replace(/(.{4})/g, "$1 ").trim()}</p>
        <p>2. Type the six digits the app shows.</p>
        <form action={run} className="space-y-2">
          {state?.error ? (
            <div role="alert" className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
              {state.error}
            </div>
          ) : null}
          <Field label="Code">
            <Input name="code" inputMode="numeric" autoComplete="one-time-code" required placeholder="123456" />
          </Field>
          <Submit label="Turn it on" />
        </form>
      </div>
    </div>
  );
}
