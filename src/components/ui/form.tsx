"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "./button";

export type ActionState =
  | {
      error?: string;
      ok?: string;
      /**
       * A warning the user can read and then go ahead anyway: the form resubmits with force=1.
       * `values` is what was typed, put back into the fields, because a form is reset once its action answers.
       */
      warn?: { text: string; matches: { href: string; label: string; detail?: string }[]; proceed: string; values?: Record<string, string> };
    }
  | undefined;
export type FormAction = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * A form bound to a server action that returns { error } on failure and
 * redirects on success. Keeps every business form uncontrolled and simple.
 */
export function ActionForm({
  action,
  children,
  className = "",
  initial,
  large = false,
  keep,
}: {
  action: FormAction;
  children: ReactNode;
  className?: string;
  initial?: ActionState;
  /** Bigger messages and buttons, for phones and tablets on the front line. */
  large?: boolean;
  /** Offered to look-only roles too: "all" for read-only and the accountant, "accountant" for the accountant alone. */
  keep?: "all" | "accountant";
}) {
  const [state, formAction] = useActionState(action, initial);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    // React resets a form once its action answers; a warning puts what was typed back so "anyway" sends it again.
    const values = state?.warn?.values;
    const form = ref.current;
    if (!values || !form) return;
    for (const [k, v] of Object.entries(values)) {
      const el = form.elements.namedItem(k);
      if (!el) continue;
      if (el instanceof HTMLInputElement) {
        if (el.type === "checkbox") el.checked = v === "on" || v === "true";
        else if (el.type !== "hidden" && el.type !== "file") el.value = v;
      } else if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el instanceof RadioNodeList) el.value = v;
    }
  }, [state]);
  return (
    <form action={formAction} className={className} ref={ref} data-keep={keep}>
      {state?.error ? (
        <div role="alert" className={`mb-4 rounded border border-bad/30 bg-bad-soft px-3 py-2 text-bad ${large ? "text-base" : "text-sm"}`}>
          {state.error}
        </div>
      ) : null}
      {state?.ok ? (
        <div role="status" className={`mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-good ${large ? "text-base" : "text-sm"}`}>
          {state.ok}
        </div>
      ) : null}
      {state?.warn ? (
        <div role="alert" className={`mb-4 rounded border border-warn/30 bg-warn-soft px-3 py-2 text-warn ${large ? "text-base" : "text-sm"}`}>
          <div className="font-medium">{state.warn.text}</div>
          <ul className="mt-1 space-y-0.5">
            {state.warn.matches.map((m) => (
              <li key={m.href}>
                <a href={m.href} className="font-medium underline">
                  {m.label}
                </a>
                {m.detail ? <span className="text-ink-2"> · {m.detail}</span> : null}
              </li>
            ))}
          </ul>
          <div className="mt-2">
            <SubmitButton variant="secondary" size={large ? "lg" : "sm"} name="force" value="1" className={large ? "w-full" : ""}>
              {state.warn.proceed}
            </SubmitButton>
          </div>
        </div>
      ) : null}
      {children}
    </form>
  );
}

export function SubmitButton({
  children,
  variant = "primary",
  size = "md",
  className = "",
  name,
  value,
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md" | "lg";
  className?: string;
  name?: string;
  value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size={size} className={className} disabled={pending} name={name} value={value}>
      {pending ? "Working…" : children}
    </Button>
  );
}
