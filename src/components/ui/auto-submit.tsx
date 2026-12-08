"use client";

import type { ReactNode } from "react";

/** A select that saves as soon as it changes: it submits the form it sits in. */
export function AutoSubmitSelect({ name, defaultValue, children, label, className = "" }: { name: string; defaultValue: string; children: ReactNode; label: string; className?: string }) {
  return (
    <select
      name={name}
      aria-label={label}
      defaultValue={defaultValue}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
      className={`rounded border border-line bg-white px-1.5 py-0.5 text-xs ${className}`}
    >
      {children}
    </select>
  );
}

/** A checkbox that saves as soon as it is ticked or cleared. */
export function AutoSubmitCheckbox({ name, defaultChecked, label }: { name: string; defaultChecked: boolean; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
      <input type="hidden" name={`${name}Shown`} value="1" />
      <input type="checkbox" name={name} defaultChecked={defaultChecked} onChange={(e) => e.currentTarget.form?.requestSubmit()} />
      {label}
    </label>
  );
}
