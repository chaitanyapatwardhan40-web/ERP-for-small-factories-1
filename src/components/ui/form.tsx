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
  const sent = useRef<FormData | null>(null);
  const send = (formData: FormData) => {
    sent.current = formData;
    return formAction(formData);
  };
  useEffect(() => {
    // React resets a form once its action answers. After a warning or an error, what was typed goes back,
    // so "anyway" sends it again and a mistake is fixed without typing everything twice. Passwords stay empty.
    const form = ref.current;
    const warned = state?.warn?.values;
    const typed = warned ? null : state?.error ? sent.current : null;
    if (!form || (!warned && !typed)) return;
    const all = (name: string) => (warned ? (warned[name] !== undefined ? [warned[name]] : []) : typed!.getAll(name).map(String));
    const seen = new Map<string, number>();
    for (const el of Array.from(form.elements)) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) || !el.name) continue;
      if (el instanceof HTMLInputElement && ["hidden", "file", "password", "submit", "button"].includes(el.type)) continue;
      const values = all(el.name);
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
        if (warned && el.type === "checkbox") el.checked = values[0] === "on" || values[0] === "true" || values[0] === el.value;
        else el.checked = values.includes(el.value);
        continue;
      }
      const i = seen.get(el.name) ?? 0;
      seen.set(el.name, i + 1);
      if (values[i] !== undefined) el.value = values[i];
    }
  }, [state]);
  return (
    <form action={send} className={className} ref={ref} data-keep={keep}>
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
