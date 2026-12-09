"use client";

import { useState, type DragEvent } from "react";
import { useFormStatus } from "react-dom";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { readDocumentAction, readSampleAction } from "@/modules/reading/actions";

/** Vercel takes a request of 4.5 MB; the form around the file needs a little of it. */
const LIMIT = 4 * 1024 * 1024;

/**
 * Drop a vendor's bill or a customer's PO, or choose it: photos are made
 * smaller on the device first, and the document is read as soon as it is in.
 */
export function ReadUpload({ kind, sample, ai }: { kind: "bill" | "order"; sample: boolean; ai: boolean }) {
  const what = kind === "bill" ? "a vendor's bill" : "a customer's PO";
  return (
    <div className="space-y-2">
      <ActionForm action={readDocumentAction} keep={kind === "bill" ? "accountant" : undefined}>
        <input type="hidden" name="kind" value={kind} />
        <Drop what={what} ai={ai} />
      </ActionForm>
      {sample ? (
        <ActionForm action={readSampleAction} className="flex flex-wrap items-center gap-2 text-sm text-ink-3" keep={kind === "bill" ? "accountant" : undefined}>
          <input type="hidden" name="kind" value={kind} />
          <span>No {kind === "bill" ? "bill" : "PO"} to hand?</span>
          <SubmitButton variant="secondary" size="sm">
            {kind === "bill" ? "Try a sample bill" : "Try a sample PO"}
          </SubmitButton>
          <span>It is made from this company&apos;s own records, then read like any other.</span>
        </ActionForm>
      ) : null}
    </div>
  );
}

function Drop({ what, ai }: { what: string; ai: boolean }) {
  const { pending } = useFormStatus();
  const [over, setOver] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");

  const take = async (input: HTMLInputElement, file: File | undefined) => {
    setProblem("");
    if (!file) return;
    let use = file;
    if (file.type.startsWith("image/") && (file.size > 1_500_000 || file.type === "image/heic")) {
      try {
        use = await shrink(file, 2000, 0.85);
      } catch {
        // Sent as it is; the server says if it is too big.
      }
    }
    if (use.size > LIMIT) {
      setProblem(`${file.name} is ${(use.size / 1024 / 1024).toFixed(1)} MB; files up to 4 MB can be read here. Print it to PDF again, or take a photo of it.`);
      input.value = "";
      return;
    }
    if (use !== file) {
      const dt = new DataTransfer();
      dt.items.add(use);
      input.files = dt.files;
    }
    setName(file.name);
    input.form?.requestSubmit();
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setOver(false);
    const input = e.currentTarget.querySelector("input[type=file]") as HTMLInputElement | null;
    const file = e.dataTransfer.files?.[0];
    if (!input || !file || pending) return;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    void take(input, file);
  };

  return (
    <>
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-4 py-5 text-center ${over ? "border-brand bg-brand-soft" : "border-ink-3 bg-white hover:bg-paper"} ${pending ? "pointer-events-none opacity-80" : ""}`}
      >
        <input
          type="file"
          name="file"
          accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/gif,image/heic"
          className="sr-only"
          disabled={pending}
          onChange={(e) => void take(e.currentTarget, e.currentTarget.files?.[0])}
        />
        {pending ? (
          <>
            <span className="text-sm font-medium">Reading {name || "the document"}…</span>
            <span className="text-xs text-ink-3">A page or two takes a few seconds; a long one up to a minute.</span>
          </>
        ) : (
          <>
            <span className="text-sm font-medium">Drop {what} here, or click to choose it</span>
            <span className="text-xs text-ink-3">
              {ai ? "A PDF or a photo, up to 4 MB." : "A PDF, up to 4 MB. Photos and scans need the AI reader; without it you type the details in beside them."} Nothing is recorded until you have looked.
            </span>
          </>
        )}
      </label>
      {problem ? (
        <p role="alert" className="mt-2 text-sm text-bad">
          {problem}
        </p>
      ) : null}
    </>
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
  return new File([blob], (file.name || "document").replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}
