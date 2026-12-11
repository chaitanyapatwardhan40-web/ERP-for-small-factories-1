import { ActionForm, SubmitButton } from "@/components/ui/form";
import { uploadAttachmentAction } from "@/modules/documents/actions";

/** Add a cert to a lot (the mill's) or to a receipt (an outside vendor's): one file, no other fields. */
export function CertUpload({ entityType, entityId, returnTo, label = "Add the cert" }: { entityType: "lot" | "receipt"; entityId: string; returnTo: string; label?: string }) {
  return (
    <ActionForm action={uploadAttachmentAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="entityType" value={entityType} />
      <input type="hidden" name="entityId" value={entityId} />
      <input type="hidden" name="kind" value="cert" />
      <input type="hidden" name="revision" value="A" />
      <input type="hidden" name="returnTo" value={returnTo} />
      <input name="file" type="file" accept="application/pdf,image/*" required className="min-w-0 flex-1 text-xs" aria-label="Cert file" />
      <SubmitButton size="sm" variant="secondary">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** Certs as links that open the file. */
export function CertLinks({ files, empty = null }: { files: { id: string; filename: string }[]; empty?: React.ReactNode }) {
  if (!files.length) return <>{empty}</>;
  return (
    <>
      {files.map((f) => (
        <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="mr-2 text-brand hover:underline" data-cert>
          {f.filename}
        </a>
      ))}
    </>
  );
}
