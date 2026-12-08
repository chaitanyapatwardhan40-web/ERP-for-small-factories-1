"use client";

import { useEffect, useRef, useState } from "react";
import { resetTrail } from "@/components/layout/back-button";

/** A quantity with big minus and plus either side, for gloved thumbs. */
export function Stepper({ name, defaultValue = 0, step = 1, min = 0, label, id }: { name: string; defaultValue?: number; step?: number; min?: number; label: string; id?: string }) {
  const [v, setV] = useState(String(defaultValue));
  const n = Number(v) || 0;
  const set = (x: number) => setV(String(Math.max(min, Math.round(x * 10000) / 10000)));
  return (
    <div className="flex items-stretch gap-2">
      <button type="button" aria-label={`Less ${label}`} onClick={() => set(n - step)} className="h-14 w-14 shrink-0 rounded-lg border border-line bg-white text-2xl font-semibold active:bg-paper">
        −
      </button>
      <input
        id={id}
        name={name}
        aria-label={label}
        inputMode="decimal"
        value={v}
        onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))}
        onFocus={(e) => e.currentTarget.select()}
        className="h-14 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 text-center text-2xl font-semibold"
      />
      <button type="button" aria-label={`More ${label}`} onClick={() => set(n + step)} className="h-14 w-14 shrink-0 rounded-lg border border-line bg-white text-2xl font-semibold active:bg-paper">
        +
      </button>
    </div>
  );
}

/** Digits for a PIN or a count: big keys, the field filled as they are pressed. */
export function KeyPad({
  name,
  label,
  masked = false,
  maxLength = 6,
  submitLabel,
  autoFocus = false,
}: {
  name: string;
  label: string;
  masked?: boolean;
  maxLength?: number;
  submitLabel: string;
  autoFocus?: boolean;
}) {
  const [v, setV] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const press = (d: string) => setV((x) => (d === "." && (x.includes(".") || masked) ? x : (x + d).slice(0, maxLength)));
  return (
    <div className="mx-auto w-full max-w-xs space-y-3">
      <input
        ref={ref}
        name={name}
        aria-label={label}
        type={masked ? "password" : "text"}
        inputMode="numeric"
        autoComplete="off"
        value={v}
        onChange={(e) => setV(e.target.value.replace(masked ? /\D/g : /[^\d.]/g, "").slice(0, maxLength))}
        className="h-16 w-full rounded-lg border border-line bg-white text-center text-3xl font-semibold tracking-[0.3em]"
      />
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => press(d)} className="h-16 rounded-lg border border-line bg-white text-2xl font-semibold active:bg-paper">
            {d}
          </button>
        ))}
        <button type="button" onClick={() => setV((x) => x.slice(0, -1))} aria-label="Delete" className="h-16 rounded-lg border border-line bg-white text-xl active:bg-paper">
          ⌫
        </button>
        <button type="button" onClick={() => press("0")} className="h-16 rounded-lg border border-line bg-white text-2xl font-semibold active:bg-paper">
          0
        </button>
        {masked ? (
          <button type="button" onClick={() => setV("")} className="h-16 rounded-lg border border-line bg-white text-base active:bg-paper">
            Clear
          </button>
        ) : (
          <button type="button" onClick={() => press(".")} className="h-16 rounded-lg border border-line bg-white text-2xl font-semibold active:bg-paper">
            .
          </button>
        )}
      </div>
      <button type="submit" className="h-16 w-full rounded-lg bg-brand text-xl font-semibold text-white active:bg-brand-dark disabled:opacity-50" disabled={!v}>
        {submitLabel}
      </button>
    </div>
  );
}

/** On a shared tablet the person is signed out after a quiet spell. */
export function IdleSignOut({ seconds }: { seconds: number }) {
  useEffect(() => {
    let t = window.setTimeout(out, seconds * 1000);
    // A full page load, so the sign-out route clears the cookie before /go renders.
    function out() {
      resetTrail();
      window.location.replace(new URL("/go/out", window.location.origin).href);
    }
    const reset = () => {
      window.clearTimeout(t);
      t = window.setTimeout(out, seconds * 1000);
    };
    const events = ["pointerdown", "keydown", "touchstart", "scroll"];
    for (const e of events) window.addEventListener(e, reset, { passive: true });
    return () => {
      window.clearTimeout(t);
      for (const e of events) window.removeEventListener(e, reset);
    };
  }, [seconds]);
  return null;
}

/** Time since something started, ticking. */
export function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (
    <span className="font-mono tabular-nums" suppressHydrationWarning>
      {h}:{String(m).padStart(2, "0")}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}

/**
 * A receipt photo from the camera, shrunk on the phone before it is sent: a
 * phone photo is several megabytes, a readable receipt is a few hundred kB.
 */
export function PhotoInput({ name, label }: { name: string; label: string }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState("");
  return (
    <div className="space-y-2">
      <label className="flex h-14 w-full cursor-pointer items-center justify-center rounded-lg border border-dashed border-ink-3 bg-white text-lg">
        {preview ? "Take it again" : label}
        <input
          type="file"
          name={name}
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={async (e) => {
            const input = e.currentTarget;
            const file = input.files?.[0];
            if (!file) return;
            try {
              const small = await shrink(file, 1600, 0.8);
              const dt = new DataTransfer();
              dt.items.add(small);
              input.files = dt.files;
              setNote(`${Math.round(small.size / 1024)} kB`);
              setPreview(URL.createObjectURL(small));
            } catch {
              setNote(`${Math.round(file.size / 1024)} kB`);
              setPreview(URL.createObjectURL(file));
            }
          }}
        />
      </label>
      {preview ? (
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={preview} alt="Receipt" className="h-24 w-24 rounded border border-line object-cover" />
          <span className="text-sm text-ink-3">{note}</span>
        </div>
      ) : null}
    </div>
  );
}

async function shrink(file: File, max: number, quality: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("no image"))), "image/jpeg", quality));
  return new File([blob], (file.name || "receipt").replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}
