import type { DocumentRead } from "@/modules/reading/service";

/** The document beside its reading: the PDF in the browser's own viewer, or the photo. */
export function DocPreview({ read }: { read: Pick<DocumentRead, "id" | "mime" | "filename" | "pages"> }) {
  const src = `/api/reads/${read.id}/file`;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate font-medium" title={read.filename}>
          {read.filename}
          {read.pages ? <span className="ml-1 font-normal text-ink-3">· {read.pages === 1 ? "1 page" : `${read.pages} pages`}</span> : null}
        </span>
        <a href={src} target="_blank" rel="noreferrer" className="shrink-0 text-brand hover:underline">
          Open in a new tab
        </a>
      </div>
      {read.mime === "application/pdf" ? (
        <iframe src={`${src}#view=FitH`} title={read.filename} className="h-[75vh] w-full rounded border border-line bg-paper" />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={read.filename} className="w-full rounded border border-line" />
      )}
    </div>
  );
}
